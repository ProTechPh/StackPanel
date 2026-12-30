// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// PayMongo Automated Checkout & Signed Webhook (Super Admin only configuration):
//   - Only Super Admin can configure PayMongo Secret Key (sk_test_/sk_live_) and
//     Webhook Signing Secret (whsk_...).
//   - Direct customers and resellers can pay online via GCash, Maya, QRPh,
//     GrabPay, or Card. Prices are computed 100% server-side from Plan records.
//   - Webhook verifies Paymongo-Signature (HMAC-SHA256 + timestamp window) and
//     fulfills idempotently: updates plan, extends expires_at, unsuspends sites.

const (
	settingPayMongoEnabled       = "paymongo_enabled"
	settingPayMongoSecretKey     = "paymongo_secret_key"
	settingPayMongoWebhookSecret = "paymongo_webhook_secret"
	settingPayMongoMethods       = "paymongo_methods"
)

var (
	paymongoFulfillMu sync.Mutex
	defaultPMMethods  = []string{"gcash", "paymaya", "qrph", "grab_pay", "card"}
)

type paymongoConfigView struct {
	Enabled        bool     `json:"enabled"`
	Mode           string   `json:"mode"` // test | live | unconfigured
	SecretMasked   string   `json:"secret_masked"`
	WebhookMasked  string   `json:"webhook_masked"`
	SecretSet      bool     `json:"secret_set"`
	WebhookSet     bool     `json:"webhook_set"`
	PaymentMethods []string `json:"payment_methods"`
}

func maskSecretPrefix(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return ""
	}
	if len(s) <= 12 {
		return "••••••••"
	}
	return s[:8] + "••••••" + s[len(s)-4:]
}

func loadPayMongoConfig(store Store) (view paymongoConfigView, secretKey, webhookSecret string) {
	secretKey = strings.TrimSpace(store.Setting(settingPayMongoSecretKey))
	webhookSecret = strings.TrimSpace(store.Setting(settingPayMongoWebhookSecret))
	methods := append([]string(nil), defaultPMMethods...)
	if raw := strings.TrimSpace(store.Setting(settingPayMongoMethods)); raw != "" {
		var parsed []string
		if json.Unmarshal([]byte(raw), &parsed) == nil && len(parsed) > 0 {
			methods = parsed
		}
	}
	mode := "unconfigured"
	if strings.HasPrefix(secretKey, "sk_live_") {
		mode = "live"
	} else if strings.HasPrefix(secretKey, "sk_test_") {
		mode = "test"
	}
	enabled := store.Setting(settingPayMongoEnabled) == "true" && secretKey != ""
	view = paymongoConfigView{
		Enabled:        enabled,
		Mode:           mode,
		SecretMasked:   maskSecretPrefix(secretKey),
		WebhookMasked:  maskSecretPrefix(webhookSecret),
		SecretSet:      secretKey != "",
		WebhookSet:     webhookSecret != "",
		PaymentMethods: methods,
	}
	return view, secretKey, webhookSecret
}

func (a *app) handleGetPayMongoConfig(w http.ResponseWriter, r *http.Request) {
	view, _, _ := loadPayMongoConfig(a.store)
	writeJSON(w, http.StatusOK, map[string]any{"data": view})
}

func (a *app) handleGetPayMongoStatus(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	// Super Admin's PayMongo gateway is only for direct customers and resellers,
	// NEVER for a reseller's child customers (who must pay their reseller directly).
	if actor != nil && actor.Role == RoleCustomer && actor.ParentID != "" {
		writeJSON(w, http.StatusOK, map[string]any{
			"data": map[string]any{
				"enabled":         false,
				"mode":            "reseller_managed",
				"payment_methods": []string{},
			},
		})
		return
	}
	view, _, _ := loadPayMongoConfig(a.store)
	writeJSON(w, http.StatusOK, map[string]any{
		"data": map[string]any{
			"enabled":         view.Enabled,
			"mode":            view.Mode,
			"payment_methods": view.PaymentMethods,
		},
	})
}

func (a *app) handlePutPayMongoConfig(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	var body struct {
		Enabled        *bool    `json:"enabled"`
		SecretKey      *string  `json:"secret_key"`
		WebhookSecret  *string  `json:"webhook_secret"`
		PaymentMethods []string `json:"payment_methods"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if body.SecretKey != nil {
		sk := strings.TrimSpace(*body.SecretKey)
		if sk != "" {
			if !strings.HasPrefix(sk, "sk_test_") && !strings.HasPrefix(sk, "sk_live_") {
				writeError(w, r, http.StatusBadRequest, "validation", "PayMongo Secret Key must start with sk_test_ or sk_live_")
				return
			}
			a.store.SetSetting(settingPayMongoSecretKey, sk)
		}
	}
	if body.WebhookSecret != nil {
		wh := strings.TrimSpace(*body.WebhookSecret)
		if wh != "" {
			if !strings.HasPrefix(wh, "whsk_") {
				writeError(w, r, http.StatusBadRequest, "validation", "PayMongo Webhook Signing Secret must start with whsk_")
				return
			}
			a.store.SetSetting(settingPayMongoWebhookSecret, wh)
		}
	}
	if len(body.PaymentMethods) > 0 {
		allowed := map[string]bool{
			"gcash": true, "paymaya": true, "qrph": true, "grab_pay": true, "card": true, "dob": true, "dob_ubp": true,
		}
		clean := make([]string, 0, len(body.PaymentMethods))
		for _, m := range body.PaymentMethods {
			m = strings.ToLower(strings.TrimSpace(m))
			if allowed[m] {
				clean = append(clean, m)
			}
		}
		if len(clean) > 0 {
			b, _ := json.Marshal(clean)
			a.store.SetSetting(settingPayMongoMethods, string(b))
		}
	}
	if body.Enabled != nil {
		if *body.Enabled {
			a.store.SetSetting(settingPayMongoEnabled, "true")
		} else {
			a.store.SetSetting(settingPayMongoEnabled, "false")
		}
	}
	view, _, _ := loadPayMongoConfig(a.store)
	a.recordAudit(actor, "billing.paymongo.config", "paymongo", "Updated PayMongo gateway settings", clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"data": view, "message": "PayMongo settings saved."})
}

func serverSidePlanPHPPrice(p Plan, cycle string) float64 {
	n := strings.ToLower(p.Name)
	var basePhp, baseAnnual float64
	switch {
	case strings.Contains(n, "reseller pro"):
		basePhp, baseAnnual = 2199, 1759
	case strings.Contains(n, "reseller"):
		basePhp, baseAnnual = 899, 719
	case strings.Contains(n, "unlimited"):
		basePhp, baseAnnual = 1299, 999
	case strings.Contains(n, "business"):
		basePhp, baseAnnual = 699, 549
	case strings.Contains(n, "growth"):
		basePhp, baseAnnual = 299, 239
	case strings.Contains(n, "starter"):
		basePhp, baseAnnual = 99, 79
	default:
		basePhp, baseAnnual = 199, 159
	}
	monthly := p.PricePHP
	if monthly <= 0 {
		monthly = basePhp
	}
	if cycle == "yearly" {
		yrMo := p.AnnualPricePHP
		if yrMo <= 0 {
			if p.PricePHP > 0 {
				yrMo = math.Round(monthly * 0.8)
			} else {
				yrMo = baseAnnual
			}
		}
		return yrMo * 12
	}
	return monthly
}

func paymongoAPIRequest(ctx context.Context, method, path, secretKey string, payload any) ([]byte, int, error) {
	var body io.Reader
	if payload != nil {
		b, err := json.Marshal(payload)
		if err != nil {
			return nil, 0, err
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, "https://api.paymongo.com/v1"+path, body)
	if err != nil {
		return nil, 0, err
	}
	auth := base64.StdEncoding.EncodeToString([]byte(secretKey + ":"))
	req.Header.Set("Authorization", "Basic "+auth)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	client := &http.Client{Timeout: 20 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	return raw, resp.StatusCode, err
}

func (a *app) handlePayMongoCreateCheckout(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	if actor.Role == RoleCustomer && actor.ParentID != "" {
		writeError(w, r, http.StatusForbidden, "reseller_managed", "Online PayMongo checkout is only available for direct accounts. Please pay your reseller using the payment methods shown in Billing & Payments.")
		return
	}
	view, secretKey, _ := loadPayMongoConfig(a.store)
	if !view.Enabled || secretKey == "" {
		writeError(w, r, http.StatusBadRequest, "paymongo_disabled", "Online PayMongo checkout is not enabled by the administrator")
		return
	}
	var body struct {
		PlanID       string `json:"plan_id"`
		BillingCycle string `json:"billing_cycle"` // monthly | yearly
		Kind         string `json:"kind"`          // renewal | upgrade
		ReturnURL    string `json:"return_url"`
		PromoCode    string `json:"promo_code"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	planID := strings.TrimSpace(body.PlanID)
	if planID == "" {
		planID = actor.PlanID
	}
	plan, ok := a.store.Plan(planID)
	if !ok {
		writeError(w, r, http.StatusBadRequest, "validation", "Selected hosting plan does not exist")
		return
	}
	if actor.Role == RoleCustomer && plan.MaxCustomers > 0 {
		writeError(w, r, http.StatusForbidden, "plan_role_mismatch", "Reseller plans require a Reseller account — please contact Support to upgrade to Reseller.")
		return
	}
	if actor.Role == RoleReseller && plan.MaxCustomers <= 0 {
		writeError(w, r, http.StatusForbidden, "plan_role_mismatch", "Reseller accounts must subscribe to a Reseller plan (e.g. Reseller Starter or Reseller Pro).")
		return
	}
	cycle := strings.ToLower(strings.TrimSpace(body.BillingCycle))
	if cycle != "yearly" {
		cycle = "monthly"
	}
	kind := strings.ToLower(strings.TrimSpace(body.Kind))
	if kind != "upgrade" {
		kind = "renewal"
	}

	phpAmount := serverSidePlanPHPPrice(*plan, cycle)
	promoNote := ""
	promoResID := ""
	if strings.TrimSpace(body.PromoCode) != "" {
		ev, err := a.evaluatePromoCode(promoProviderForBuyer(actor), actor.ID, body.PromoCode, phpAmount)
		if err != nil {
			writeError(w, r, http.StatusBadRequest, "invalid_promo", err.Error())
			return
		}
		phpAmount = ev.FinalAmount
		promoNote = fmt.Sprintf(" · Promo %s (%s)", ev.Code, ev.Label)
		promoResID = ev.ResourceID
	}
	centavos := int64(math.Round(phpAmount * 100))
	if centavos < 2000 {
		centavos = 2000
		phpAmount = 20
	}

	// Build safe return URL on the current panel origin.
	scheme := "https"
	if r.TLS == nil && !strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https") {
		scheme = "http"
	}
	returnBase := scheme + "://" + r.Host + "/#billing"

	// Create pending payment_proof record first so we can embed its ID in metadata.
	proof := a.store.CreateResource("payment_proofs", Resource{
		OrganizationID: actor.OrganizationID,
		OwnerID:        actor.ID,
		Fields: map[string]any{
			"provider_id":    "",
			"customer_name":  actor.Name,
			"customer_email": actor.Email,
			"kind":           kind,
			"plan_id":        plan.ID,
			"plan_name":      plan.Name,
			"billing_cycle":  cycle,
			"method":         "PayMongo",
			"amount":         phpAmount,
			"currency":       "PHP",
			"reference_no":   "pending",
			"notes":          "PayMongo Online Checkout (" + view.Mode + ")" + promoNote,
			"promo_res_id":   promoResID,
			"status":         "pending",
			"gateway":        "paymongo",
		},
	})

	cycleLabel := "Monthly (+1 month)"
	if cycle == "yearly" {
		cycleLabel = "Yearly (+1 year)"
	}
	payload := map[string]any{
		"data": map[string]any{
			"attributes": map[string]any{
				"send_email_receipt": true,
				"show_description":   true,
				"show_line_items":    true,
				"description":        fmt.Sprintf("%s — %s (%s)", appName(), plan.Name, cycleLabel),
				"payment_method_types": view.PaymentMethods,
				"line_items": []map[string]any{
					{
						"currency":    "PHP",
						"amount":      centavos,
						"name":        fmt.Sprintf("%s Plan (%s)", plan.Name, cycleLabel),
						"quantity":    1,
						"description": fmt.Sprintf("Account: %s", actor.Email),
					},
				},
				"billing": map[string]any{
					"name":  actor.Name,
					"email": actor.Email,
				},
				"reference_number": proof.ID,
				"metadata": map[string]string{
					"proof_id":      proof.ID,
					"user_id":       actor.ID,
					"plan_id":       plan.ID,
					"billing_cycle": cycle,
					"kind":          kind,
				},
				"success_url": returnBase,
				"cancel_url":  returnBase,
			},
		},
	}

	raw, code, err := paymongoAPIRequest(r.Context(), http.MethodPost, "/checkout_sessions", secretKey, payload)
	if err != nil {
		_, _ = a.store.UpdateResource("payment_proofs", proof.ID, map[string]any{"status": "rejected", "admin_note": "PayMongo unreachable"})
		writeError(w, r, http.StatusBadGateway, "paymongo_unreachable", "Could not reach PayMongo API: "+err.Error())
		return
	}
	if code < 200 || code >= 300 {
		_, _ = a.store.UpdateResource("payment_proofs", proof.ID, map[string]any{"status": "rejected", "admin_note": "PayMongo error"})
		writeError(w, r, http.StatusBadGateway, "paymongo_error", paymongoErrorMsg(raw, code))
		return
	}
	var env struct {
		Data struct {
			ID         string `json:"id"`
			Attributes struct {
				CheckoutURL string `json:"checkout_url"`
			} `json:"attributes"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &env); err != nil || env.Data.Attributes.CheckoutURL == "" {
		writeError(w, r, http.StatusBadGateway, "paymongo_error", "Unexpected response from PayMongo")
		return
	}
	_, _ = a.store.UpdateResource("payment_proofs", proof.ID, map[string]any{
		"checkout_session_id": env.Data.ID,
		"reference_no":        env.Data.ID,
	})
	a.recordAudit(actor, "billing.paymongo.checkout", env.Data.ID,
		fmt.Sprintf("Started PayMongo checkout for %s (%s, ₱%.2f)", plan.Name, cycle, phpAmount), clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"data": map[string]any{
			"checkout_url": env.Data.Attributes.CheckoutURL,
			"session_id":   env.Data.ID,
			"proof_id":     proof.ID,
			"amount_php":   phpAmount,
		},
	})
}

func paymongoErrorMsg(raw []byte, code int) string {
	var parsed struct {
		Errors []struct {
			Detail string `json:"detail"`
		} `json:"errors"`
	}
	if json.Unmarshal(raw, &parsed) == nil && len(parsed.Errors) > 0 && parsed.Errors[0].Detail != "" {
		return parsed.Errors[0].Detail
	}
	return fmt.Sprintf("PayMongo API returned HTTP %d", code)
}

func verifyPayMongoSignature(header, webhookSecret string, rawBody []byte, isLive bool) bool {
	if webhookSecret == "" || header == "" {
		return false
	}
	parts := map[string]string{}
	for _, seg := range strings.Split(header, ",") {
		kv := strings.SplitN(strings.TrimSpace(seg), "=", 2)
		if len(kv) == 2 {
			parts[strings.TrimSpace(kv[0])] = strings.TrimSpace(kv[1])
		}
	}
	tsStr := parts["t"]
	if tsStr == "" {
		return false
	}
	ts, err := strconv.ParseInt(tsStr, 10, 64)
	if err != nil {
		return false
	}
	// Reject replays older/newer than 10 minutes
	diff := time.Now().Unix() - ts
	if diff < -600 || diff > 600 {
		return false
	}
	wantSig := parts["te"]
	if isLive && parts["li"] != "" {
		wantSig = parts["li"]
	} else if wantSig == "" {
		wantSig = parts["li"]
	}
	if wantSig == "" {
		return false
	}
	mac := hmac.New(sha256.New, []byte(webhookSecret))
	mac.Write([]byte(tsStr))
	mac.Write([]byte("."))
	mac.Write(rawBody)
	gotSig := hex.EncodeToString(mac.Sum(nil))
	return hmac.Equal([]byte(strings.ToLower(gotSig)), []byte(strings.ToLower(wantSig)))
}

func (a *app) fulfillPayMongoProof(ctx context.Context, proofID, sessionID, paymentRef, ip string) (bool, string) {
	paymongoFulfillMu.Lock()
	defer paymongoFulfillMu.Unlock()

	var proof *Resource
	if proofID != "" {
		if r, ok := a.store.Resource("payment_proofs", proofID); ok {
			proof = r
		}
	}
	if proof == nil && sessionID != "" {
		for _, r := range a.store.Resources("payment_proofs") {
			if fieldStr(r, "checkout_session_id") == sessionID {
				cp := r
				proof = &cp
				break
			}
		}
	}
	if proof == nil {
		return false, "proof not found"
	}
	if fieldStr(*proof, "status") == "approved" {
		return true, "already fulfilled"
	}

	target, found := a.store.UserByID(proof.OwnerID)
	if !found {
		return false, "user not found"
	}
	now := time.Now().UTC()
	planID := fieldStr(*proof, "plan_id")
	cycle := fieldStr(*proof, "billing_cycle")
	if cycle != "yearly" {
		cycle = "monthly"
	}
	patch := map[string]any{"billing_cycle": cycle}
	if planID != "" {
		if _, ok := a.store.Plan(planID); ok {
			patch["plan_id"] = planID
		}
	}
	base := now
	if target.ExpiresAt != "" {
		if curExp, err := time.Parse(time.RFC3339, target.ExpiresAt); err == nil && curExp.After(now) {
			base = curExp
		}
	}
	nextExp := base.AddDate(0, 1, 0)
	if cycle == "yearly" {
		nextExp = base.AddDate(1, 0, 0)
	}
	patch["expires_at"] = nextExp.Format(time.RFC3339)

	wasSuspended := target.Status == "suspended"
	if wasSuspended {
		patch["status"] = "active"
	}
	a.store.UpdateUser(target.ID, patch)
	if wasSuspended {
		a.suspendAccountResources(ctx, a.reactivationAffectedIDs(target), false)
	}
	if pid := fieldStr(*proof, "promo_res_id"); pid != "" {
		a.incrementPromoUsage(pid, target.ID)
	}

	ref := paymentRef
	if ref == "" {
		ref = sessionID
	}
	a.recordPaymentProfit(target, fieldFloat(*proof, "amount"), fieldStr(*proof, "plan_name"), "pm:"+ref, true)
	_, _ = a.store.UpdateResource("payment_proofs", proof.ID, map[string]any{
		"status":       "approved",
		"reference_no": ref,
		"admin_note":   "Auto-verified via PayMongo",
		"reviewed_by":  "PayMongo Auto",
		"reviewed_at":  now.Format(time.RFC3339),
	})
	a.recordAudit(target, "billing.paymongo.paid", proof.ID,
		"PayMongo auto-approved "+fieldStr(*proof, "plan_name")+" ("+cycle+") until "+nextExp.Format("2006-01-02"), ip)
	pmSummary := fmt.Sprintf("Account: %s (%s)\nPlan: %s (%s)\nRef: %s\nRenewed until: %s",
		target.Name, target.Email, fieldStr(*proof, "plan_name"), cycle, ref, nextExp.Format("Jan 2, 2006"))
	a.notifyAdminsAsync("billing", "PayMongo Auto-Payment Received", pmSummary)
	a.notifyUserChannelsAsync(target.ID, "billing", "Payment Confirmed (PayMongo)", pmSummary)
	return true, "Renewed until " + nextExp.Format("2006-01-02")
}

func (a *app) handlePayMongoWebhook(w http.ResponseWriter, r *http.Request) {
	view, _, webhookSecret := loadPayMongoConfig(a.store)
	if !view.Enabled || webhookSecret == "" {
		writeError(w, r, http.StatusUnauthorized, "webhook_unconfigured", "PayMongo webhook is not configured")
		return
	}
	rawBody, err := io.ReadAll(io.LimitReader(r.Body, 2<<20))
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "bad_body", "Could not read webhook payload")
		return
	}
	sig := r.Header.Get("Paymongo-Signature")
	if !verifyPayMongoSignature(sig, webhookSecret, rawBody, view.Mode == "live") {
		writeError(w, r, http.StatusUnauthorized, "invalid_signature", "Invalid PayMongo webhook signature")
		return
	}

	var event struct {
		Data struct {
			Attributes struct {
				Type string `json:"type"`
				Data struct {
					ID         string `json:"id"`
					Attributes struct {
						ReferenceNumber string            `json:"reference_number"`
						Metadata        map[string]string `json:"metadata"`
						Payments        []struct {
							ID string `json:"id"`
						} `json:"payments"`
					} `json:"attributes"`
				} `json:"data"`
			} `json:"attributes"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rawBody, &event); err != nil {
		writeError(w, r, http.StatusBadRequest, "bad_json", "Invalid JSON")
		return
	}
	if event.Data.Attributes.Type == "checkout_session.payment.paid" {
		cs := event.Data.Attributes.Data
		proofID := cs.Attributes.Metadata["proof_id"]
		if proofID == "" {
			proofID = cs.Attributes.ReferenceNumber
		}
		payID := cs.ID
		if len(cs.Attributes.Payments) > 0 && cs.Attributes.Payments[0].ID != "" {
			payID = cs.Attributes.Payments[0].ID
		}
		a.fulfillPayMongoProof(r.Context(), proofID, cs.ID, payID, clientIP(r))
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *app) handlePayMongoVerifySession(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	view, secretKey, _ := loadPayMongoConfig(a.store)
	if !view.Enabled || secretKey == "" {
		writeError(w, r, http.StatusBadRequest, "paymongo_disabled", "PayMongo is not enabled")
		return
	}
	sid := strings.TrimSpace(r.PathValue("id"))
	if sid == "" || strings.ContainsAny(sid, "/\\ ?#&") {
		writeError(w, r, http.StatusBadRequest, "validation", "Invalid checkout session ID")
		return
	}
	// Verify caller owns the proof for this session (unless super admin).
	var proofID string
	for _, pr := range a.store.Resources("payment_proofs") {
		if fieldStr(pr, "checkout_session_id") == sid {
			if actor.Role != RoleSuperAdmin && pr.OwnerID != actor.ID {
				writeError(w, r, http.StatusForbidden, "forbidden", "Session does not belong to your account")
				return
			}
			proofID = pr.ID
			break
		}
	}
	if proofID == "" {
		writeError(w, r, http.StatusNotFound, "not_found", "Checkout session not found")
		return
	}
	raw, code, err := paymongoAPIRequest(r.Context(), http.MethodGet, "/checkout_sessions/"+sid, secretKey, nil)
	if err != nil || code < 200 || code >= 300 {
		writeError(w, r, http.StatusBadGateway, "paymongo_error", paymongoErrorMsg(raw, code))
		return
	}
	var env struct {
		Data struct {
			Attributes struct {
				Status        string `json:"status"`
				PaymentIntent struct {
					Attributes struct {
						Status string `json:"status"`
					} `json:"attributes"`
				} `json:"payment_intent"`
				Payments []struct {
					ID         string `json:"id"`
					Attributes struct {
						Status string `json:"status"`
					} `json:"attributes"`
				} `json:"payments"`
			} `json:"attributes"`
		} `json:"data"`
	}
	_ = json.Unmarshal(raw, &env)
	paid := env.Data.Attributes.PaymentIntent.Attributes.Status == "succeeded"
	payID := sid
	for _, p := range env.Data.Attributes.Payments {
		if p.Attributes.Status == "paid" {
			paid = true
			if p.ID != "" {
				payID = p.ID
			}
			break
		}
	}
	if !paid {
		writeJSON(w, http.StatusOK, map[string]any{"paid": false, "message": "Payment is still pending on PayMongo."})
		return
	}
	ok, msg := a.fulfillPayMongoProof(r.Context(), proofID, sid, payID, clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"paid": ok, "message": msg})
}
