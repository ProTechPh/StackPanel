// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"
)

// Profit Tracking & Reseller Withdrawal System:
//   - Tracks Admin Profit vs Reseller Profit on every approved payment (Manual + PayMongo).
//   - When a Reseller's customer pays Super Admin directly (Direct-to-Admin mode),
//     the payment is automatically split by reseller_share_pct:
//       Reseller Profit -> credited to Reseller's Withdrawable Wallet
//       Admin Profit    -> recorded as Super Admin net profit
//   - Direct customers & Reseller plan renewals -> 100% Admin Profit.
//   - Reseller self-collected payments (Handled by Reseller mode) -> tracked as Reseller Self-Collected Profit.
//   - Resellers can request GCash/Maya/Bank withdrawals from their Withdrawable Wallet;
//     Super Admin verifies & marks Paid or Rejects (auto-refunding balance).

type profitSplitConfig struct {
	ResellerSharePct float64 `json:"reseller_share_pct"` // e.g. 20 = 20% to reseller, 80% to admin
	MinWithdrawPHP   float64 `json:"min_withdraw_php"`   // e.g. 100
}

type resellerWallet struct {
	BalancePHP       float64 `json:"balance_php"`        // withdrawable balance held by admin
	TotalEarnedPHP   float64 `json:"total_earned_php"`   // total reseller profit (admin-collected share)
	SelfCollectedPHP float64 `json:"self_collected_php"` // total collected directly by reseller
	TotalWithdrawn   float64 `json:"total_withdrawn_php"`
}

var resellerWalletMu sync.Mutex

func (a *app) loadProfitSplitConfig() profitSplitConfig {
	cfg := profitSplitConfig{
		ResellerSharePct: 20,
		MinWithdrawPHP:   100,
	}
	if raw := strings.TrimSpace(a.store.Setting("profit_split_config")); raw != "" {
		_ = json.Unmarshal([]byte(raw), &cfg)
	}
	if cfg.ResellerSharePct < 1 || cfg.ResellerSharePct > 90 {
		cfg.ResellerSharePct = 20
	}
	if cfg.MinWithdrawPHP < 20 {
		cfg.MinWithdrawPHP = 100
	}
	return cfg
}

func (a *app) saveProfitSplitConfig(cfg profitSplitConfig) {
	b, _ := json.Marshal(cfg)
	a.store.SetSetting("profit_split_config", string(b))
}

func (a *app) loadResellerWallet(resellerID string) resellerWallet {
	var w resellerWallet
	if raw := strings.TrimSpace(a.store.Setting("reseller_wallet_" + resellerID)); raw != "" {
		_ = json.Unmarshal([]byte(raw), &w)
	}
	return w
}

func (a *app) saveResellerWallet(resellerID string, w resellerWallet) {
	b, _ := json.Marshal(w)
	a.store.SetSetting("reseller_wallet_"+resellerID, string(b))
}

// recordPaymentProfit records profit breakdown in `profit_ledger` and credits
// the Reseller's withdrawable wallet when a Reseller's customer paid Admin directly.
// collectedByAdmin = true when Super Admin received the funds (PayMongo or provider_id == "").
func (a *app) recordPaymentProfit(customer *User, amountPHP float64, planName, paymentRef string, collectedByAdmin bool) {
	if customer == nil || amountPHP <= 0 {
		return
	}
	amountPHP = math.Round(amountPHP*100) / 100

	resellerWalletMu.Lock()
	defer resellerWalletMu.Unlock()

	// Idempotency guard: never double-record the same payment reference for the same customer
	if paymentRef != "" {
		for _, r := range a.store.Resources("profit_ledger") {
			if fieldStr(r, "payment_ref") == paymentRef && fieldStr(r, "customer_id") == customer.ID {
				return
			}
		}
	}

	cfg := a.loadProfitSplitConfig()
	resellerID := ""
	resellerName := ""
	adminProfit := amountPHP
	resellerProfit := 0.0
	kind := "direct_customer"

	if customer.Role == RoleReseller {
		kind = "reseller_plan"
	} else if customer.ParentID != "" {
		if res, ok := a.store.UserByID(customer.ParentID); ok && res.Role == RoleReseller {
			resellerID = res.ID
			resellerName = res.Name
			if collectedByAdmin {
				kind = "reseller_client_direct_admin"
				resellerProfit = math.Round(amountPHP*(cfg.ResellerSharePct/100.0)*100) / 100
				adminProfit = math.Round((amountPHP-resellerProfit)*100) / 100
				w := a.loadResellerWallet(res.ID)
				w.BalancePHP = math.Round((w.BalancePHP+resellerProfit)*100) / 100
				w.TotalEarnedPHP = math.Round((w.TotalEarnedPHP+resellerProfit)*100) / 100
				a.saveResellerWallet(res.ID, w)
				a.notifyUserChannelsAsync(res.ID, "billing",
					fmt.Sprintf("Profit Credited: ₱%.2f!", resellerProfit),
					fmt.Sprintf("Client: %s (%s)\nPlan: %s (Paid ₱%.2f to Admin)\nYour Share (%.0f%%): ₱%.2f\nWithdrawable Balance: ₱%.2f",
						customer.Name, customer.Email, planName, amountPHP, cfg.ResellerSharePct, resellerProfit, w.BalancePHP))
			} else {
				kind = "reseller_client_self_collected"
				resellerProfit = amountPHP
				adminProfit = 0
				w := a.loadResellerWallet(res.ID)
				w.SelfCollectedPHP = math.Round((w.SelfCollectedPHP+resellerProfit)*100) / 100
				a.saveResellerWallet(res.ID, w)
			}
		}
	}

	a.store.CreateResource("profit_ledger", Resource{
		OrganizationID: customer.OrganizationID,
		OwnerID:        resellerID,
		Fields: map[string]any{
			"kind":               kind,
			"customer_id":        customer.ID,
			"customer_name":      customer.Name,
			"customer_email":     customer.Email,
			"reseller_id":        resellerID,
			"reseller_name":      resellerName,
			"plan_name":          planName,
			"gross_php":          amountPHP,
			"admin_profit_php":   adminProfit,
			"reseller_profit_php": resellerProfit,
			"reseller_share_pct": cfg.ResellerSharePct,
			"collected_by_admin": collectedByAdmin,
			"payment_ref":        paymentRef,
			"at":                 time.Now().UTC().Format(time.RFC3339),
		},
	})
}

func (a *app) handleProfitSummary(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	if actor.Role != RoleSuperAdmin && actor.Role != RoleReseller {
		writeError(w, r, http.StatusForbidden, "forbidden", "Profit tracking is available to Admins and Resellers only")
		return
	}
	cfg := a.loadProfitSplitConfig()
	ledgerAll := a.store.Resources("profit_ledger")
	withdrawAll := a.store.Resources("reseller_withdrawals")

	if actor.Role == RoleSuperAdmin {
		var totalGross, totalAdminProfit, totalResellerProfit, totalPendingWithdraw float64
		resellerGross := map[string]float64{}
		resellerAdminProf := map[string]float64{}
		resellerOwnProf := map[string]float64{}

		entries := make([]map[string]any, 0, len(ledgerAll))
		for _, rec := range ledgerAll {
			g := fieldFloat(rec, "gross_php")
			ap := fieldFloat(rec, "admin_profit_php")
			rp := fieldFloat(rec, "reseller_profit_php")
			rid := fieldStr(rec, "reseller_id")
			totalGross += g
			totalAdminProfit += ap
			totalResellerProfit += rp
			if rid != "" {
				resellerGross[rid] += g
				resellerAdminProf[rid] += ap
				resellerOwnProf[rid] += rp
			}
			row := map[string]any{"id": rec.ID}
			for k, v := range rec.Fields {
				row[k] = v
			}
			entries = append(entries, row)
		}
		sort.Slice(entries, func(i, j int) bool {
			return fmt.Sprint(entries[i]["at"]) > fmt.Sprint(entries[j]["at"])
		})
		if len(entries) > 50 {
			entries = entries[:50]
		}

		withdrawals := make([]map[string]any, 0, len(withdrawAll))
		for _, rec := range withdrawAll {
			if fieldStr(rec, "status") == "pending" {
				totalPendingWithdraw += fieldFloat(rec, "amount")
			}
			row := map[string]any{"id": rec.ID, "created_at": rec.CreatedAt}
			for k, v := range rec.Fields {
				row[k] = v
			}
			withdrawals = append(withdrawals, row)
		}
		sort.Slice(withdrawals, func(i, j int) bool {
			return fmt.Sprint(withdrawals[i]["created_at"]) > fmt.Sprint(withdrawals[j]["created_at"])
		})

		resellers := []map[string]any{}
		for _, u := range a.store.Users() {
			if u.Role != RoleReseller {
				continue
			}
			rw := a.loadResellerWallet(u.ID)
			clientCount := 0
			for _, cu := range a.store.Users() {
				if cu.ParentID == u.ID {
					clientCount++
				}
			}
			resellers = append(resellers, map[string]any{
				"id":                  u.ID,
				"name":                u.Name,
				"email":               u.Email,
				"clients":             clientCount,
				"direct_to_admin":     a.resellerBillingDirectToAdmin(u.ID),
				"gross_sales_php":     math.Round(resellerGross[u.ID]*100) / 100,
				"admin_profit_php":    math.Round(resellerAdminProf[u.ID]*100) / 100,
				"reseller_profit_php": math.Round(resellerOwnProf[u.ID]*100) / 100,
				"balance_php":         rw.BalancePHP,
				"self_collected_php":  rw.SelfCollectedPHP,
				"total_withdrawn_php": rw.TotalWithdrawn,
			})
		}

		writeJSON(w, http.StatusOK, map[string]any{
			"data": map[string]any{
				"role":   "super_admin",
				"config": cfg,
				"totals": map[string]any{
					"gross_revenue_php":    math.Round(totalGross*100) / 100,
					"admin_profit_php":     math.Round(totalAdminProfit*100) / 100,
					"reseller_profit_php":  math.Round(totalResellerProfit*100) / 100,
					"pending_withdraw_php": math.Round(totalPendingWithdraw*100) / 100,
				},
				"resellers":   resellers,
				"withdrawals": withdrawals,
				"ledger":      entries,
			},
		})
		return
	}

	// Reseller view
	rw := a.loadResellerWallet(actor.ID)
	var clientSales float64
	entries := []map[string]any{}
	for _, rec := range ledgerAll {
		if fieldStr(rec, "reseller_id") != actor.ID {
			continue
		}
		clientSales += fieldFloat(rec, "gross_php")
		row := map[string]any{"id": rec.ID}
		for k, v := range rec.Fields {
			row[k] = v
		}
		entries = append(entries, row)
	}
	sort.Slice(entries, func(i, j int) bool {
		return fmt.Sprint(entries[i]["at"]) > fmt.Sprint(entries[j]["at"])
	})
	if len(entries) > 40 {
		entries = entries[:40]
	}

	withdrawals := []map[string]any{}
	for _, rec := range withdrawAll {
		if rec.OwnerID != actor.ID {
			continue
		}
		row := map[string]any{"id": rec.ID, "created_at": rec.CreatedAt}
		for k, v := range rec.Fields {
			row[k] = v
		}
		withdrawals = append(withdrawals, row)
	}
	sort.Slice(withdrawals, func(i, j int) bool {
		return fmt.Sprint(withdrawals[i]["created_at"]) > fmt.Sprint(withdrawals[j]["created_at"])
	})

	writeJSON(w, http.StatusOK, map[string]any{
		"data": map[string]any{
			"role":             "reseller",
			"config":           cfg,
			"wallet":           rw,
			"client_sales_php": math.Round(clientSales*100) / 100,
			"total_profit_php": math.Round((rw.TotalEarnedPHP+rw.SelfCollectedPHP)*100) / 100,
			"withdrawals":      withdrawals,
			"ledger":           entries,
		},
	})
}

func (a *app) handlePutProfitConfig(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	var body struct {
		ResellerSharePct *float64 `json:"reseller_share_pct"`
		MinWithdrawPHP   *float64 `json:"min_withdraw_php"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	cfg := a.loadProfitSplitConfig()
	if body.ResellerSharePct != nil {
		p := *body.ResellerSharePct
		if p < 1 || p > 90 {
			writeError(w, r, http.StatusBadRequest, "validation", "Reseller profit share must be between 1% and 90%")
			return
		}
		cfg.ResellerSharePct = p
	}
	if body.MinWithdrawPHP != nil {
		m := *body.MinWithdrawPHP
		if m < 20 || m > 100000 {
			writeError(w, r, http.StatusBadRequest, "validation", "Minimum withdrawal must be between ₱20 and ₱100,000")
			return
		}
		cfg.MinWithdrawPHP = m
	}
	a.saveProfitSplitConfig(cfg)
	a.recordAudit(actor, "billing.profit_config.update", "profit",
		fmt.Sprintf("reseller_share=%.0f%% min_withdraw=₱%.0f", cfg.ResellerSharePct, cfg.MinWithdrawPHP), clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": "Profit split & withdrawal settings saved!",
		"data":    cfg,
	})
}

func (a *app) handleRequestResellerWithdrawal(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	if actor.Role != RoleReseller {
		writeError(w, r, http.StatusForbidden, "forbidden", "Only Resellers can request profit withdrawals")
		return
	}
	var body struct {
		Amount        float64 `json:"amount"`
		Method        string  `json:"method"` // GCash | Maya | Bank Transfer
		AccountName   string  `json:"account_name"`
		AccountNumber string  `json:"account_number"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	cfg := a.loadProfitSplitConfig()
	method := strings.TrimSpace(body.Method)
	if method == "" {
		method = "GCash"
	}
	acctName := strings.TrimSpace(body.AccountName)
	acctNum := strings.TrimSpace(body.AccountNumber)
	if acctName == "" || acctNum == "" {
		writeError(w, r, http.StatusBadRequest, "validation", "Enter your payout account name and number (GCash / Maya / Bank)")
		return
	}

	if math.IsNaN(body.Amount) || math.IsInf(body.Amount, 0) {
		writeError(w, r, http.StatusBadRequest, "validation", "Invalid withdrawal amount")
		return
	}

	resellerWalletMu.Lock()
	rw := a.loadResellerWallet(actor.ID)
	amt := math.Round(body.Amount*100) / 100
	if amt < cfg.MinWithdrawPHP {
		resellerWalletMu.Unlock()
		writeError(w, r, http.StatusBadRequest, "validation", fmt.Sprintf("Minimum withdrawal is ₱%.2f", cfg.MinWithdrawPHP))
		return
	}
	if amt > rw.BalancePHP {
		resellerWalletMu.Unlock()
		writeError(w, r, http.StatusBadRequest, "insufficient_balance", fmt.Sprintf("Requested ₱%.2f exceeds your withdrawable balance (₱%.2f)", amt, rw.BalancePHP))
		return
	}
	rw.BalancePHP = math.Round((rw.BalancePHP-amt)*100) / 100
	a.saveResellerWallet(actor.ID, rw)
	resellerWalletMu.Unlock()

	rec := a.store.CreateResource("reseller_withdrawals", Resource{
		OrganizationID: actor.OrganizationID,
		OwnerID:        actor.ID,
		Fields: map[string]any{
			"reseller_id":    actor.ID,
			"reseller_name":  actor.Name,
			"reseller_email": actor.Email,
			"amount":         amt,
			"method":         method,
			"account_name":   acctName,
			"account_number": acctNum,
			"status":         "pending",
			"note":           "",
		},
	})
	a.recordAudit(actor, "billing.withdrawal.request", rec.ID, fmt.Sprintf("₱%.2f via %s", amt, method), clientIP(r))
	a.notifyAdminsAsync("billing",
		fmt.Sprintf("New Reseller Withdrawal Request: ₱%.2f", amt),
		fmt.Sprintf("Reseller: %s (%s)\nMethod: %s\nAccount: %s (%s)\nReview in Billing & Payments.",
			actor.Name, actor.Email, method, acctName, acctNum))

	writeJSON(w, http.StatusCreated, map[string]any{
		"ok":      true,
		"message": fmt.Sprintf("Withdrawal request for ₱%.2f submitted!", amt),
		"data":    publicResource(rec),
	})
}

func (a *app) handleReviewResellerWithdrawal(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	id := r.PathValue("id")
	rec, ok := a.store.Resource("reseller_withdrawals", id)
	if !ok {
		writeError(w, r, http.StatusNotFound, "not_found", "Withdrawal request not found")
		return
	}
	if fieldStr(*rec, "status") != "pending" {
		writeError(w, r, http.StatusConflict, "already_reviewed", "This withdrawal request has already been "+fieldStr(*rec, "status"))
		return
	}
	var body struct {
		Action string `json:"action"` // paid | reject
		Note   string `json:"note"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	action := strings.ToLower(strings.TrimSpace(body.Action))
	if action != "paid" && action != "reject" {
		writeError(w, r, http.StatusBadRequest, "validation", "action must be paid or reject")
		return
	}
	amt := fieldFloat(*rec, "amount")
	resellerID := rec.OwnerID
	resellerName := fieldStr(*rec, "reseller_name")

	resellerWalletMu.Lock()
	rw := a.loadResellerWallet(resellerID)
	if action == "paid" {
		rw.TotalWithdrawn = math.Round((rw.TotalWithdrawn+amt)*100) / 100
	} else {
		rw.BalancePHP = math.Round((rw.BalancePHP+amt)*100) / 100
	}
	a.saveResellerWallet(resellerID, rw)
	resellerWalletMu.Unlock()

	newStatus := "paid"
	if action == "reject" {
		newStatus = "rejected"
	}
	_, _ = a.store.UpdateResource("reseller_withdrawals", id, map[string]any{
		"status":      newStatus,
		"note":        strings.TrimSpace(body.Note),
		"reviewed_by": actor.Email,
		"reviewed_at": time.Now().UTC().Format(time.RFC3339),
	})
	a.recordAudit(actor, "billing.withdrawal."+newStatus, id, fmt.Sprintf("₱%.2f for %s", amt, resellerName), clientIP(r))
	if action == "paid" {
		a.notifyUserChannelsAsync(resellerID, "billing",
			fmt.Sprintf("Withdrawal Sent: ₱%.2f!", amt),
			fmt.Sprintf("Your %s withdrawal of ₱%.2f has been sent! %s", fieldStr(*rec, "method"), amt, strings.TrimSpace(body.Note)))
	} else {
		a.notifyUserChannelsAsync(resellerID, "billing",
			fmt.Sprintf("Withdrawal Rejected (₱%.2f Refunded)", amt),
			fmt.Sprintf("Reason: %s\n₱%.2f was returned to your withdrawable balance.", strings.TrimSpace(body.Note), amt))
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": "Withdrawal marked as " + newStatus + ".",
	})
}
