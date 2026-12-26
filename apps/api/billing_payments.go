// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"
)

// Manual Billing & Payment Proof Portal (GCash / Maya / Bank / QR):
//   - Super Admin configures payment methods & QR for direct customers and resellers.
//   - Resellers can configure their OWN payment methods & QR for their customers.
//   - Customers (including suspended/overdue accounts) can view their provider's
//     payment details and upload payment receipts for renewals or plan upgrades.
//   - 1-Click Approve automatically updates plan, extends expires_at (+1mo/+1yr),
//     and reactivates suspended accounts & sites.

type paymentMethodsConfig struct {
	ProviderID   string `json:"provider_id"`
	ProviderName string `json:"provider_name"`
	GCashName    string `json:"gcash_name"`
	GCashNumber  string `json:"gcash_number"`
	MayaName     string `json:"maya_name"`
	MayaNumber   string `json:"maya_number"`
	BankInfo     string `json:"bank_info"`
	Instructions string `json:"instructions"`
	QRImage      string `json:"qr_image"`
}

const (
	maxQRImageBytes      = 1_500_000 // ~1.5 MB base64 data URL
	maxReceiptImageBytes = 2_500_000 // ~2.5 MB base64 data URL
)

func validDataImageURL(s string, maxBytes int) bool {
	s = strings.TrimSpace(s)
	if s == "" {
		return true
	}
	if len(s) > maxBytes {
		return false
	}
	return strings.HasPrefix(s, "data:image/png;base64,") ||
		strings.HasPrefix(s, "data:image/jpeg;base64,") ||
		strings.HasPrefix(s, "data:image/jpg;base64,") ||
		strings.HasPrefix(s, "data:image/webp;base64,")
}

func (a *app) loadPaymentMethodsForProvider(providerID string) paymentMethodsConfig {
	key := "billing_methods_admin"
	providerName := appName() + " Billing"
	if providerID != "" {
		key = "billing_methods_" + providerID
		if u, ok := a.store.UserByID(providerID); ok && u.Name != "" {
			providerName = u.Name
		}
	}
	cfg := paymentMethodsConfig{
		ProviderID:   providerID,
		ProviderName: providerName,
	}
	if raw := strings.TrimSpace(a.store.Setting(key)); raw != "" {
		_ = json.Unmarshal([]byte(raw), &cfg)
		cfg.ProviderID = providerID
		if cfg.ProviderName == "" {
			cfg.ProviderName = providerName
		}
	}
	return cfg
}

func paymentMethodsConfigured(c paymentMethodsConfig) bool {
	return strings.TrimSpace(c.GCashNumber) != "" ||
		strings.TrimSpace(c.MayaNumber) != "" ||
		strings.TrimSpace(c.BankInfo) != "" ||
		strings.TrimSpace(c.QRImage) != "" ||
		strings.TrimSpace(c.Instructions) != ""
}

func (a *app) handleGetPaymentMethods(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	switch actor.Role {
	case RoleSuperAdmin:
		own := a.loadPaymentMethodsForProvider("")
		writeJSON(w, http.StatusOK, map[string]any{"data": own, "own": own})
	case RoleReseller:
		own := a.loadPaymentMethodsForProvider(actor.ID)
		upstream := a.loadPaymentMethodsForProvider("")
		writeJSON(w, http.StatusOK, map[string]any{"data": upstream, "own": own, "upstream": upstream})
	default:
		// Customer: use reseller's payment methods if configured, else fall back to admin's.
		var provider paymentMethodsConfig
		if actor.ParentID != "" {
			resCfg := a.loadPaymentMethodsForProvider(actor.ParentID)
			if paymentMethodsConfigured(resCfg) {
				provider = resCfg
			}
		}
		if !paymentMethodsConfigured(provider) {
			provider = a.loadPaymentMethodsForProvider("")
		}
		writeJSON(w, http.StatusOK, map[string]any{"data": provider})
	}
}

func (a *app) handlePutPaymentMethods(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	if actor.Role != RoleSuperAdmin && actor.Role != RoleReseller {
		writeError(w, r, http.StatusForbidden, "forbidden", "Only administrators and resellers can configure payment methods")
		return
	}
	var body struct {
		ProviderName string `json:"provider_name"`
		GCashName    string `json:"gcash_name"`
		GCashNumber  string `json:"gcash_number"`
		MayaName     string `json:"maya_name"`
		MayaNumber   string `json:"maya_number"`
		BankInfo     string `json:"bank_info"`
		Instructions string `json:"instructions"`
		QRImage      string `json:"qr_image"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if !validDataImageURL(body.QRImage, maxQRImageBytes) {
		writeError(w, r, http.StatusBadRequest, "validation", "QR image must be a PNG, JPEG, or WebP under 1.5 MB")
		return
	}
	providerID := ""
	key := "billing_methods_admin"
	if actor.Role == RoleReseller {
		providerID = actor.ID
		key = "billing_methods_" + actor.ID
	}
	cfg := paymentMethodsConfig{
		ProviderID:   providerID,
		ProviderName: strings.TrimSpace(body.ProviderName),
		GCashName:    strings.TrimSpace(body.GCashName),
		GCashNumber:  strings.TrimSpace(body.GCashNumber),
		MayaName:     strings.TrimSpace(body.MayaName),
		MayaNumber:   strings.TrimSpace(body.MayaNumber),
		BankInfo:     strings.TrimSpace(body.BankInfo),
		Instructions: strings.TrimSpace(body.Instructions),
		QRImage:      strings.TrimSpace(body.QRImage),
	}
	b, _ := json.Marshal(cfg)
	a.store.SetSetting(key, string(b))
	a.recordAudit(actor, "billing.payment_methods.update", key, "Updated billing payment methods", clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"data": cfg, "message": "Payment methods saved."})
}

func (a *app) handleListPaymentProofs(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	all := a.store.Resources("payment_proofs")
	out := make([]Resource, 0, len(all))
	for _, res := range all {
		switch actor.Role {
		case RoleSuperAdmin:
			out = append(out, res)
		case RoleReseller:
			if res.OwnerID == actor.ID || fieldStr(res, "provider_id") == actor.ID {
				out = append(out, res)
			}
		default:
			if res.OwnerID == actor.ID {
				out = append(out, res)
			}
		}
	}
	// Newest first
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	listResponse(w, r, out)
}

func (a *app) handleCreatePaymentProof(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	var body struct {
		Kind         string  `json:"kind"`          // renewal | upgrade
		PlanID       string  `json:"plan_id"`       // target plan ID
		BillingCycle string  `json:"billing_cycle"` // monthly | yearly
		Method       string  `json:"method"`        // GCash | Maya | Bank Transfer | Other
		Amount       float64 `json:"amount"`
		Currency     string  `json:"currency"` // PHP | USD
		ReferenceNo  string  `json:"reference_no"`
		Notes        string  `json:"notes"`
		ReceiptImage string  `json:"receipt_image"`
		PromoCode    string  `json:"promo_code"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	kind := strings.ToLower(strings.TrimSpace(body.Kind))
	if kind != "renewal" && kind != "upgrade" {
		kind = "renewal"
	}
	cycle := strings.ToLower(strings.TrimSpace(body.BillingCycle))
	if cycle != "yearly" {
		cycle = "monthly"
	}
	method := strings.TrimSpace(body.Method)
	if method == "" {
		method = "GCash"
	}
	currency := strings.ToUpper(strings.TrimSpace(body.Currency))
	if currency != "USD" {
		currency = "PHP"
	}
	ref := strings.TrimSpace(body.ReferenceNo)
	if ref == "" && strings.TrimSpace(body.ReceiptImage) == "" {
		writeError(w, r, http.StatusBadRequest, "validation", "Provide a reference number or upload a payment receipt image")
		return
	}
	if !validDataImageURL(body.ReceiptImage, maxReceiptImageBytes) {
		writeError(w, r, http.StatusBadRequest, "validation", "Receipt image must be PNG, JPEG, or WebP under 2.5 MB")
		return
	}
	if body.Amount <= 0 || body.Amount > 10_000_000 {
		writeError(w, r, http.StatusBadRequest, "validation", "Payment amount must be greater than 0")
		return
	}
	planID := strings.TrimSpace(body.PlanID)
	if planID == "" {
		planID = actor.PlanID
	}
	planName := ""
	if planID != "" {
		if pl, ok := a.store.Plan(planID); ok {
			if actor.Role == RoleCustomer && pl.MaxCustomers > 0 {
				writeError(w, r, http.StatusForbidden, "plan_role_mismatch", "Reseller plans require a Reseller account — please contact Support to upgrade to Reseller.")
				return
			}
			planName = pl.Name
		} else {
			writeError(w, r, http.StatusBadRequest, "validation", "Selected plan does not exist")
			return
		}
	}

	providerID := ""
	if actor.Role == RoleCustomer && actor.ParentID != "" {
		providerID = actor.ParentID
	}

	notesText := strings.TrimSpace(body.Notes)
	promoResID := ""
	if strings.TrimSpace(body.PromoCode) != "" {
		ev, err := a.evaluatePromoCode(promoProviderForBuyer(actor), actor.ID, body.PromoCode, body.Amount)
		if err != nil {
			writeError(w, r, http.StatusBadRequest, "invalid_promo", err.Error())
			return
		}
		promoResID = ev.ResourceID
		promoTag := fmt.Sprintf("Promo %s (%s)", ev.Code, ev.Label)
		if notesText != "" {
			notesText += " · " + promoTag
		} else {
			notesText = promoTag
		}
	}

	res := a.store.CreateResource("payment_proofs", Resource{
		OrganizationID: actor.OrganizationID,
		OwnerID:        actor.ID,
		Fields: map[string]any{
			"provider_id":    providerID,
			"customer_name":  actor.Name,
			"customer_email": actor.Email,
			"kind":           kind,
			"plan_id":        planID,
			"plan_name":      planName,
			"billing_cycle":  cycle,
			"method":         method,
			"amount":         body.Amount,
			"currency":       currency,
			"reference_no":   ref,
			"notes":          notesText,
			"promo_res_id":   promoResID,
			"receipt_image":  strings.TrimSpace(body.ReceiptImage),
			"status":         "pending",
		},
	})
	a.recordAudit(actor, "billing.proof.submit", res.ID,
		"Submitted payment proof ("+method+", ref: "+ref+") for "+planName, clientIP(r))
	a.notifyProviderAsync(providerID, "billing",
		"New Payment Proof Submitted",
		fmt.Sprintf("Customer: %s (%s)\nPlan: %s (%s)\nMethod: %s · Amount: %s %.2f\nRef: %s\nReview in Billing & Payments.",
			actor.Name, actor.Email, planName, cycle, method, currency, body.Amount, ref))
	writeJSON(w, http.StatusCreated, map[string]any{
		"data":    res,
		"message": "Payment proof submitted! Your host will verify and activate your plan shortly.",
	})
}

func (a *app) handleReviewPaymentProof(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	if actor.Role != RoleSuperAdmin && actor.Role != RoleReseller {
		writeError(w, r, http.StatusForbidden, "forbidden", "Only administrators and resellers can review payment proofs")
		return
	}
	id := r.PathValue("id")
	res, ok := a.store.Resource("payment_proofs", id)
	if !ok {
		writeError(w, r, http.StatusNotFound, "not_found", "Payment proof not found")
		return
	}
	if actor.Role == RoleReseller && fieldStr(*res, "provider_id") != actor.ID {
		writeError(w, r, http.StatusForbidden, "forbidden", "You can only review payment proofs for your own customers")
		return
	}
	if fieldStr(*res, "status") != "pending" {
		writeError(w, r, http.StatusConflict, "already_reviewed", "This payment proof has already been "+fieldStr(*res, "status"))
		return
	}

	var body struct {
		Action    string `json:"action"` // approve | reject
		AdminNote string `json:"admin_note"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	action := strings.ToLower(strings.TrimSpace(body.Action))
	if action != "approve" && action != "reject" {
		writeError(w, r, http.StatusBadRequest, "validation", "action must be approve or reject")
		return
	}

	now := time.Now().UTC()
	if action == "approve" {
		target, found := a.store.UserByID(res.OwnerID)
		if !found {
			writeError(w, r, http.StatusNotFound, "not_found", "Customer account no longer exists")
			return
		}
		planID := fieldStr(*res, "plan_id")
		cycle := fieldStr(*res, "billing_cycle")
		if cycle != "yearly" {
			cycle = "monthly"
		}
		patch := map[string]any{
			"billing_cycle": cycle,
		}
		if planID != "" {
			pl, exists := a.store.Plan(planID)
			if !exists {
				writeError(w, r, http.StatusBadRequest, "validation", "Requested plan no longer exists")
				return
			}
			if actor.Role == RoleReseller {
				if err := a.resellerCanAssignPlan(actor, pl); err != nil {
					writeError(w, r, http.StatusForbidden, "plan_limit", err.Error())
					return
				}
			}
			patch["plan_id"] = planID
		}
		// Extend expires_at from max(now, current expires_at)
		base := now
		if target.ExpiresAt != "" {
			if curExp, err := time.Parse(time.RFC3339, target.ExpiresAt); err == nil && curExp.After(now) {
				base = curExp
			}
		}
		var nextExp time.Time
		if cycle == "yearly" {
			nextExp = base.AddDate(1, 0, 0)
		} else {
			nextExp = base.AddDate(0, 1, 0)
		}
		patch["expires_at"] = nextExp.Format(time.RFC3339)

		wasSuspended := target.Status == "suspended"
		if wasSuspended {
			patch["status"] = "active"
		}
		a.store.UpdateUser(target.ID, patch)
		if wasSuspended {
			a.suspendAccountResources(r.Context(), a.reactivationAffectedIDs(target), false)
		}
		if pid := fieldStr(*res, "promo_res_id"); pid != "" {
			a.incrementPromoUsage(pid, target.ID)
		}

		updated, _ := a.store.UpdateResource("payment_proofs", id, map[string]any{
			"status":      "approved",
			"admin_note":  strings.TrimSpace(body.AdminNote),
			"reviewed_by": actor.Email,
			"reviewed_at": now.Format(time.RFC3339),
		})
		a.recordAudit(actor, "billing.proof.approve", id,
			"Approved payment proof for "+target.Email+" (renewed until "+nextExp.Format("2006-01-02")+")", clientIP(r))
		a.notifyUserChannelsAsync(target.ID, "billing",
			"Payment Approved & Plan Renewed",
			fmt.Sprintf("Your payment for %s (%s) was approved!\nNew renewal date: %s.",
				fieldStr(*res, "plan_name"), cycle, nextExp.Format("Jan 2, 2006")))
		writeJSON(w, http.StatusOK, map[string]any{
			"data":    updated,
			"message": "Payment approved! Account renewed until " + nextExp.Format("2006-01-02") + ".",
		})
		return
	}

	updated, _ := a.store.UpdateResource("payment_proofs", id, map[string]any{
		"status":      "rejected",
		"admin_note":  strings.TrimSpace(body.AdminNote),
		"reviewed_by": actor.Email,
		"reviewed_at": now.Format(time.RFC3339),
	})
	a.recordAudit(actor, "billing.proof.reject", id,
		"Rejected payment proof "+id+": "+strings.TrimSpace(body.AdminNote), clientIP(r))
	a.notifyUserChannelsAsync(res.OwnerID, "billing",
		"Payment Proof Rejected",
		fmt.Sprintf("Your payment proof (%s, Ref: %s) was rejected.\nReason: %s",
			fieldStr(*res, "method"), fieldStr(*res, "reference_no"), strings.TrimSpace(body.AdminNote)))
	writeJSON(w, http.StatusOK, map[string]any{
		"data":    updated,
		"message": "Payment proof rejected.",
	})
}

// reactivationAffectedIDs returns target.ID plus (when target is a Reseller)
// all non-individually-suspended child customers so their sites resume when
// the reseller renews.
func (a *app) reactivationAffectedIDs(target *User) map[string]bool {
	affected := map[string]bool{target.ID: true}
	if target.Role == RoleReseller {
		for _, child := range a.store.Users() {
			if child.ParentID == target.ID && child.Status != "suspended" {
				affected[child.ID] = true
			}
		}
	}
	return affected
}
