// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"math/big"
	"net/http"
	"net/mail"
	"strings"
	"sync"
	"time"
)

// Forgot Password with 6-Digit Email OTP:
//   - POST /api/v1/auth/forgot-password  { email }
//   - POST /api/v1/auth/reset-password   { email, otp, new_password }
// Uses StackPanel's configured Outbound SMTP Relay (Email -> SMTP Relay) so
// OTP emails land in Primary Inbox (Brevo / Resend / SES / Gmail), falling back
// to local Postfix (127.0.0.1:25) if no relay is configured.

type otpEntry struct {
	Hash      []byte
	Salt      string
	ExpiresAt time.Time
	Attempts  int
	SentAt    time.Time
}

var (
	otpMu          sync.Mutex
	otpStore       = map[string]*otpEntry{}
	otpRateByIP    = map[string][]time.Time{}
	otpRateByEmail = map[string][]time.Time{}
)

func allowOTPRate(m map[string][]time.Time, key string, window time.Duration, max int) bool {
	now := time.Now()
	cutoff := now.Add(-window)
	prev := m[key]
	kept := prev[:0]
	for _, ts := range prev {
		if ts.After(cutoff) {
			kept = append(kept, ts)
		}
	}
	if len(kept) >= max {
		m[key] = kept
		return false
	}
	m[key] = append(kept, now)
	return true
}

func generateSixDigitOTP() (string, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(1_000_000))
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%06d", n.Int64()), nil
}

func hashOTP(salt, otp string) []byte {
	sum := sha256.Sum256([]byte(salt + ":" + otp))
	return sum[:]
}

func (a *app) sendPasswordResetEmail(toEmail, userName, otp string) error {
	cfg := loadSMTPRelayConfig(a.store)
	pass := strings.TrimSpace(a.store.Setting(settingSMTPRelayPass))

	from := cfg.FromAddress
	if from == "" && cfg.Enabled && strings.Contains(cfg.Username, "@") {
		from = cfg.Username
	}
	if from == "" {
		host := strings.TrimSpace(a.store.Setting("panel_hostname"))
		if host == "" {
			host = "localhost"
		}
		from = "noreply@" + host
	}
	if addr, err := mail.ParseAddress(from); err == nil {
		from = addr.Address
	}

	brand := appName()
	if userName == "" {
		userName = "there"
	}
	msg := strings.Join([]string{
		fmt.Sprintf("From: %s <%s>", brand, from),
		fmt.Sprintf("To: %s", toEmail),
		fmt.Sprintf("Subject: %s — Your Password Reset Code: %s", brand, otp),
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=UTF-8",
		"",
		fmt.Sprintf("Hi %s,", userName),
		"",
		fmt.Sprintf("We received a request to reset your %s password.", brand),
		"",
		fmt.Sprintf("Your 6-digit verification code is: %s", otp),
		"",
		"This code expires in 10 minutes. If you did not request a password reset, you can safely ignore this email.",
		"",
		"— " + brand,
		"",
	}, "\r\n")

	if cfg.Enabled && cfg.Host != "" {
		return sendViaSMTPRelay(cfg.Host, cfg.Port, cfg.Username, pass, from, toEmail, []byte(msg))
	}
	return sendViaSMTPRelay("127.0.0.1", 25, "", "", from, toEmail, []byte(msg))
}

func (a *app) handleForgotPasswordOTP(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Email string `json:"email"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	email := strings.ToLower(strings.TrimSpace(body.Email))
	if email == "" || !strings.Contains(email, "@") {
		writeError(w, r, http.StatusBadRequest, "validation", "Please enter a valid email address")
		return
	}
	ip := clientIP(r)

	otpMu.Lock()
	ipOK := allowOTPRate(otpRateByIP, ip, time.Hour, 8)
	emailOK := allowOTPRate(otpRateByEmail, email, 15*time.Minute, 3)
	otpMu.Unlock()

	if !ipOK || !emailOK {
		writeError(w, r, http.StatusTooManyRequests, "rate_limited", "Too many reset requests — please wait a few minutes and try again")
		return
	}

	genericResp := map[string]any{
		"ok":      true,
		"message": "If an account with that email exists, a 6-digit verification code has been sent to your inbox.",
	}

	u, found := a.store.UserByEmail(email)
	if !found || u.Status == "suspended" {
		writeJSON(w, http.StatusOK, genericResp)
		return
	}

	otp, err := generateSixDigitOTP()
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "otp_failed", "Could not generate verification code")
		return
	}
	saltBytes := make([]byte, 12)
	_, _ = rand.Read(saltBytes)
	salt := hex.EncodeToString(saltBytes)

	otpMu.Lock()
	if len(otpStore) > 2000 {
		now := time.Now()
		for k, v := range otpStore {
			if now.After(v.ExpiresAt) {
				delete(otpStore, k)
			}
		}
	}
	otpStore[email] = &otpEntry{
		Hash:      hashOTP(salt, otp),
		Salt:      salt,
		ExpiresAt: time.Now().Add(10 * time.Minute),
		Attempts:  0,
		SentAt:    time.Now(),
	}
	otpMu.Unlock()

	if err := a.sendPasswordResetEmail(u.Email, u.Name, otp); err != nil {
		otpMu.Lock()
		delete(otpStore, email)
		otpMu.Unlock()
		a.log.Error("password reset email failed", "email", u.Email, "err", err)
		writeError(w, r, http.StatusBadGateway, "email_failed",
			"Could not send OTP email — please ask the administrator to check Email → SMTP Relay settings.")
		return
	}

	a.recordAudit(u, "auth.forgot_password", u.Email, "Sent 6-digit password reset OTP via email", ip)
	writeJSON(w, http.StatusOK, genericResp)
}

func (a *app) handleResetPasswordOTP(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Email       string `json:"email"`
		OTP         string `json:"otp"`
		NewPassword string `json:"new_password"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	email := strings.ToLower(strings.TrimSpace(body.Email))
	otp := strings.TrimSpace(body.OTP)
	if email == "" || len(otp) != 6 {
		writeError(w, r, http.StatusBadRequest, "validation", "Enter your email and the 6-digit verification code")
		return
	}
	if len(body.NewPassword) < 8 {
		writeError(w, r, http.StatusBadRequest, "validation", "New password must be at least 8 characters")
		return
	}

	otpMu.Lock()
	entry, exists := otpStore[email]
	if !exists || time.Now().After(entry.ExpiresAt) {
		delete(otpStore, email)
		otpMu.Unlock()
		writeError(w, r, http.StatusBadRequest, "otp_expired", "Verification code is invalid or expired — please request a new code")
		return
	}
	entry.Attempts++
	if entry.Attempts > 5 {
		delete(otpStore, email)
		otpMu.Unlock()
		writeError(w, r, http.StatusTooManyRequests, "otp_locked", "Too many wrong codes — please request a new verification code")
		return
	}
	want := hashOTP(entry.Salt, otp)
	match := subtle.ConstantTimeCompare(entry.Hash, want) == 1
	if match {
		delete(otpStore, email)
	}
	otpMu.Unlock()

	if !match {
		writeError(w, r, http.StatusBadRequest, "otp_invalid", "Incorrect 6-digit verification code")
		return
	}

	u, found := a.store.UserByEmail(email)
	if !found {
		writeError(w, r, http.StatusNotFound, "not_found", "Account not found")
		return
	}

	hash, salt := hashPassword(body.NewPassword)
	a.store.UpdateUser(u.ID, map[string]any{
		"password_hash":        hash,
		"salt":                 salt,
		"must_change_password": false,
	})
	a.sessions.deleteUserExcept(u.ID, "")
	ip := clientIP(r)
	a.recordLogin(u.Email, ip, true, "password reset via email OTP")
	a.recordAudit(u, "auth.reset_password", u.Email, "Password reset completed via email OTP (all old sessions revoked)", ip)

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": "Password updated! All previous sessions were signed out. You can now sign in with your new password.",
	})
}
