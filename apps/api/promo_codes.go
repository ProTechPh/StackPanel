// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"fmt"
	"math"
	"net/http"
	"regexp"
	"strings"
	"time"
)

// Promo Codes / Vouchers (Super Admin & Reseller manage; Customers & Resellers redeem):
//   - GET    /api/v1/billing/promos           (admin/reseller)
//   - POST   /api/v1/billing/promos           (admin/reseller)
//   - DELETE /api/v1/billing/promos/{id}      (admin/reseller)
//   - POST   /api/v1/billing/promos/validate  (any authenticated user)

var rePromoCode = regexp.MustCompile(`^[A-Z0-9_-]{3,24}$`)

func promoProviderKey(actor *User) string {
	if actor != nil && actor.Role == RoleReseller {
		return actor.ID
	}
	return "platform"
}

func promoProviderForBuyer(buyer *User) string {
	if buyer != nil && buyer.Role == RoleCustomer && buyer.ParentID != "" {
		return buyer.ParentID
	}
	return "platform"
}

type promoEval struct {
	ResourceID     string  `json:"id"`
	Code           string  `json:"code"`
	DiscountType   string  `json:"discount_type"` // percent | fixed
	DiscountValue  float64 `json:"discount_value"`
	DiscountAmount float64 `json:"discount_amount"`
	FinalAmount    float64 `json:"final_amount"`
	Label          string  `json:"label"`
}

func (a *app) evaluatePromoCode(providerKey, buyerUserID, rawCode string, baseAmount float64) (*promoEval, error) {
	code := strings.ToUpper(strings.TrimSpace(rawCode))
	if code == "" {
		return nil, fmt.Errorf("promo code is required")
	}
	for _, res := range a.store.Resources("promo_codes") {
		if fieldStr(res, "code") != code {
			continue
		}
		prov := fieldStr(res, "provider_id")
		// Platform promos work for direct customers & resellers; reseller promos work for their customers.
		if prov != providerKey && prov != "platform" {
			continue
		}
		active, _ := res.Fields["active"].(bool)
		if !active {
			return nil, fmt.Errorf("promo code %s is inactive", code)
		}
		if buyerUserID != "" {
			for _, uid := range fieldStrSlice(res, "used_by") {
				if uid == buyerUserID {
					return nil, fmt.Errorf("you have already used promo code %s on this account", code)
				}
			}
		}
		if expStr := strings.TrimSpace(fieldStr(res, "expires_at")); expStr != "" {
			if exp, err := time.Parse("2006-01-02", expStr); err == nil {
				if time.Now().UTC().After(exp.Add(24 * time.Hour)) {
					return nil, fmt.Errorf("promo code %s has expired", code)
				}
			}
		}
		maxUses := int(fieldInt(res, "max_uses"))
		uses := int(fieldInt(res, "uses"))
		if maxUses > 0 && uses >= maxUses {
			return nil, fmt.Errorf("promo code %s has reached its usage limit", code)
		}
		dType := fieldStr(res, "discount_type")
		dVal := fieldFloat(res, "discount_value")
		var disc float64
		label := ""
		if dType == "fixed" {
			disc = dVal
			label = fmt.Sprintf("-%.0f off", dVal)
		} else {
			dType = "percent"
			disc = math.Round(baseAmount*(dVal/100.0)*100) / 100
			label = fmt.Sprintf("-%.0f%% off", dVal)
		}
		if disc > baseAmount {
			disc = baseAmount
		}
		finalAmt := math.Round((baseAmount-disc)*100) / 100
		if finalAmt < 0 {
			finalAmt = 0
		}
		return &promoEval{
			ResourceID:     res.ID,
			Code:           code,
			DiscountType:   dType,
			DiscountValue:  dVal,
			DiscountAmount: disc,
			FinalAmount:    finalAmt,
			Label:          label,
		}, nil
	}
	return nil, fmt.Errorf("invalid promo code %q", code)
}

func (a *app) incrementPromoUsage(resourceID, buyerUserID string) {
	if resourceID == "" {
		return
	}
	if res, ok := a.store.Resource("promo_codes", resourceID); ok {
		usedBy := fieldStrSlice(*res, "used_by")
		if buyerUserID != "" {
			for _, uid := range usedBy {
				if uid == buyerUserID {
					return // already counted for this user
				}
			}
			usedBy = append(usedBy, buyerUserID)
		}
		uses := int(fieldInt(*res, "uses")) + 1
		_, _ = a.store.UpdateResource("promo_codes", resourceID, map[string]any{
			"uses":    uses,
			"used_by": usedBy,
		})
	}
}

func (a *app) handleListPromos(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	pkey := promoProviderKey(actor)
	out := []map[string]any{}
	for _, res := range a.store.Resources("promo_codes") {
		if actor.Role != RoleSuperAdmin && fieldStr(res, "provider_id") != pkey {
			continue
		}
		row := map[string]any{"id": res.ID}
		for k, v := range res.Fields {
			row[k] = v
		}
		out = append(out, row)
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": out})
}

func (a *app) handleCreatePromo(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	pkey := promoProviderKey(actor)
	var body struct {
		Code          string  `json:"code"`
		DiscountType  string  `json:"discount_type"` // percent | fixed
		DiscountValue float64 `json:"discount_value"`
		MaxUses       int     `json:"max_uses"`
		ExpiresAt     string  `json:"expires_at"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	code := strings.ToUpper(strings.TrimSpace(body.Code))
	if !rePromoCode.MatchString(code) {
		writeError(w, r, http.StatusBadRequest, "validation", "Code must be 3-24 characters (A-Z, 0-9, -, _)")
		return
	}
	dType := strings.ToLower(strings.TrimSpace(body.DiscountType))
	if dType != "percent" && dType != "fixed" {
		dType = "percent"
	}
	if body.DiscountValue <= 0 {
		writeError(w, r, http.StatusBadRequest, "validation", "Discount value must be greater than 0")
		return
	}
	if dType == "percent" && body.DiscountValue > 90 {
		writeError(w, r, http.StatusBadRequest, "validation", "Percentage discount cannot exceed 90%")
		return
	}
	if body.MaxUses < 0 {
		body.MaxUses = 0
	}
	exp := strings.TrimSpace(body.ExpiresAt)
	if exp != "" {
		if _, err := time.Parse("2006-01-02", exp); err != nil {
			writeError(w, r, http.StatusBadRequest, "validation", "Invalid expiry date (use YYYY-MM-DD)")
			return
		}
	}
	for _, existing := range a.store.Resources("promo_codes") {
		if fieldStr(existing, "code") == code && fieldStr(existing, "provider_id") == pkey {
			writeError(w, r, http.StatusConflict, "duplicate", "Promo code "+code+" already exists")
			return
		}
	}
	rec := a.store.CreateResource("promo_codes", Resource{
		OrganizationID: actor.OrganizationID,
		OwnerID:        actor.ID,
		Fields: map[string]any{
			"code":           code,
			"provider_id":    pkey,
			"discount_type":  dType,
			"discount_value": body.DiscountValue,
			"max_uses":       body.MaxUses,
			"uses":           0,
			"expires_at":     exp,
			"active":         true,
		},
	})
	a.recordAudit(actor, "billing.promo.create", code, fmt.Sprintf("%s %.2f", dType, body.DiscountValue), clientIP(r))
	writeJSON(w, http.StatusCreated, map[string]any{
		"ok":      true,
		"message": "Promo code " + code + " created!",
		"data":    publicResource(rec),
	})
}

func (a *app) handleDeletePromo(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	pkey := promoProviderKey(actor)
	id := r.PathValue("id")
	res, ok := a.store.Resource("promo_codes", id)
	if !ok {
		writeError(w, r, http.StatusNotFound, "not_found", "Promo code not found")
		return
	}
	if actor.Role != RoleSuperAdmin && fieldStr(*res, "provider_id") != pkey {
		writeError(w, r, http.StatusForbidden, "forbidden", "Cannot delete another provider's promo code")
		return
	}
	a.store.DeleteResource("promo_codes", id)
	a.recordAudit(actor, "billing.promo.delete", fieldStr(*res, "code"), "deleted", clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "message": "Promo code deleted."})
}

func (a *app) handleValidatePromo(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	var body struct {
		Code   string  `json:"code"`
		Amount float64 `json:"amount"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if body.Amount <= 0 {
		body.Amount = 100
	}
	ev, err := a.evaluatePromoCode(promoProviderForBuyer(actor), actor.ID, body.Code, body.Amount)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_promo", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "data": ev})
}
