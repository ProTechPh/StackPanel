// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

// Name.com Registrar API v4 Integration:
//   - Live API:    https://api.name.com/v4
//   - Sandbox API: https://api.dev.name.com/v4
//   - Auth: HTTP Basic Auth (Username + API Token, token stored encrypted at rest)
//   - Safe Payment-First Flow: Customers search live availability & marked-up PHP/USD prices,
//     submit a domain order with payment reference, and Super Admin clicks "Approve & Register"
//     to trigger live Name.com registration (preventing unauthorized balance drain).

type namecomStoredConfig struct {
	Enabled            bool    `json:"enabled"`
	Mode               string  `json:"mode"` // test | live
	Username           string  `json:"username"`
	TokenEnc           string  `json:"token_enc"`
	USDToPHP           float64 `json:"usd_to_php"`
	MarkupPct          float64 `json:"markup_pct"`
	MarkupPHP          float64 `json:"markup_php"`
	DefaultNameservers string  `json:"default_nameservers"`
}

type namecomPublicConfig struct {
	Enabled            bool    `json:"enabled"`
	Mode               string  `json:"mode"`
	Username           string  `json:"username,omitempty"`
	TokenSet           bool    `json:"token_set,omitempty"`
	TokenMasked        string  `json:"token_masked,omitempty"`
	USDToPHP           float64 `json:"usd_to_php"`
	MarkupPct          float64 `json:"markup_pct"`
	MarkupPHP          float64 `json:"markup_php"`
	DefaultNameservers string  `json:"default_nameservers,omitempty"`
}

var (
	domainOrderMu sync.Mutex
	reDomainLabel = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)
	defaultTLDs   = []string{"com", "net", "org", "tech", "site", "online", "xyz", "shop", "store", "io"}
)

func (a *app) loadNameComConfig() (namecomStoredConfig, string) {
	cfg := namecomStoredConfig{
		Mode:      "test",
		USDToPHP:  58,
		MarkupPct: 15,
		MarkupPHP: 100,
	}
	if raw := strings.TrimSpace(a.store.Setting("namecom_config")); raw != "" {
		_ = json.Unmarshal([]byte(raw), &cfg)
	}
	if cfg.Mode != "live" {
		cfg.Mode = "test"
	}
	if cfg.USDToPHP <= 0 {
		cfg.USDToPHP = 58
	}
	if cfg.MarkupPct < 0 {
		cfg.MarkupPct = 0
	}
	if cfg.MarkupPHP < 0 {
		cfg.MarkupPHP = 0
	}
	var token string
	if cfg.TokenEnc != "" {
		if dec, err := decryptSecret(cfg.TokenEnc); err == nil {
			token = dec
		}
	}
	return cfg, token
}

func namecomBaseURL(mode string) string {
	if mode == "live" {
		return "https://api.name.com/v4"
	}
	return "https://api.dev.name.com/v4"
}

func namecomAPIRequest(ctx context.Context, mode, username, token, method, path string, payload any) ([]byte, int, error) {
	var body io.Reader
	if payload != nil {
		b, err := json.Marshal(payload)
		if err != nil {
			return nil, 0, err
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, namecomBaseURL(mode)+path, body)
	if err != nil {
		return nil, 0, err
	}
	req.SetBasicAuth(username, token)
	req.Header.Set("Accept", "application/json")
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	client := &http.Client{
		Timeout: 20 * time.Second,
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12},
		},
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	return raw, resp.StatusCode, err
}

func namecomErrMsg(raw []byte, code int) string {
	var e struct {
		Message string `json:"message"`
		Details string `json:"details"`
	}
	if json.Unmarshal(raw, &e) == nil && e.Message != "" {
		if e.Details != "" {
			return e.Message + ": " + e.Details
		}
		return e.Message
	}
	return fmt.Sprintf("Name.com API returned HTTP %d", code)
}

func maskSecretToken(tok string) string {
	if len(tok) <= 8 {
		if tok == "" {
			return ""
		}
		return "••••••••"
	}
	return tok[:4] + "••••" + tok[len(tok)-4:]
}

func computeDomainPrices(wholesaleUSD float64, cfg namecomStoredConfig) (sellPHP float64, sellUSD float64) {
	if wholesaleUSD <= 0 {
		return 0, 0
	}
	phpBase := wholesaleUSD * cfg.USDToPHP
	sellPHP = math.Round(phpBase*(1.0+cfg.MarkupPct/100.0) + cfg.MarkupPHP)
	sellUSD = math.Round((sellPHP/cfg.USDToPHP)*100) / 100
	return sellPHP, sellUSD
}

func (a *app) handleGetNameComConfig(w http.ResponseWriter, r *http.Request) {
	cfg, tok := a.loadNameComConfig()
	writeJSON(w, http.StatusOK, map[string]any{
		"data": namecomPublicConfig{
			Enabled:            cfg.Enabled,
			Mode:               cfg.Mode,
			Username:           cfg.Username,
			TokenSet:           tok != "",
			TokenMasked:        maskSecretToken(tok),
			USDToPHP:           cfg.USDToPHP,
			MarkupPct:          cfg.MarkupPct,
			MarkupPHP:          cfg.MarkupPHP,
			DefaultNameservers: cfg.DefaultNameservers,
		},
	})
}

func (a *app) handleGetNameComStatus(w http.ResponseWriter, r *http.Request) {
	cfg, tok := a.loadNameComConfig()
	writeJSON(w, http.StatusOK, map[string]any{
		"data": namecomPublicConfig{
			Enabled:   cfg.Enabled && cfg.Username != "" && tok != "",
			Mode:      cfg.Mode,
			USDToPHP:  cfg.USDToPHP,
			MarkupPct: cfg.MarkupPct,
			MarkupPHP: cfg.MarkupPHP,
		},
	})
}

func (a *app) handlePutNameComConfig(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	var body struct {
		Enabled            *bool    `json:"enabled"`
		Mode               string   `json:"mode"`
		Username           string   `json:"username"`
		Token              string   `json:"token"`
		USDToPHP           *float64 `json:"usd_to_php"`
		MarkupPct          *float64 `json:"markup_pct"`
		MarkupPHP          *float64 `json:"markup_php"`
		DefaultNameservers string   `json:"default_nameservers"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	cfg, _ := a.loadNameComConfig()
	if body.Enabled != nil {
		cfg.Enabled = *body.Enabled
	}
	if m := strings.ToLower(strings.TrimSpace(body.Mode)); m == "live" || m == "test" {
		cfg.Mode = m
	}
	if u := strings.TrimSpace(body.Username); u != "" {
		cfg.Username = u
	}
	if tok := strings.TrimSpace(body.Token); tok != "" {
		enc, err := encryptSecret(tok)
		if err != nil {
			writeError(w, r, http.StatusInternalServerError, "encrypt_failed", "Could not encrypt API token")
			return
		}
		cfg.TokenEnc = enc
	}
	if body.USDToPHP != nil && *body.USDToPHP > 0 {
		cfg.USDToPHP = *body.USDToPHP
	}
	if body.MarkupPct != nil && *body.MarkupPct >= 0 && *body.MarkupPct <= 500 {
		cfg.MarkupPct = *body.MarkupPct
	}
	if body.MarkupPHP != nil && *body.MarkupPHP >= 0 && *body.MarkupPHP <= 50000 {
		cfg.MarkupPHP = *body.MarkupPHP
	}
	cfg.DefaultNameservers = strings.TrimSpace(body.DefaultNameservers)

	b, _ := json.Marshal(cfg)
	a.store.SetSetting("namecom_config", string(b))
	a.recordAudit(actor, "domains.namecom.config", cfg.Mode, fmt.Sprintf("enabled=%v user=%s markup=%.0f%%+₱%.0f", cfg.Enabled, cfg.Username, cfg.MarkupPct, cfg.MarkupPHP), clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": "Name.com API settings saved!",
	})
}

func (a *app) handleTestNameComConfig(w http.ResponseWriter, r *http.Request) {
	cfg, tok := a.loadNameComConfig()
	if cfg.Username == "" || tok == "" {
		writeError(w, r, http.StatusBadRequest, "unconfigured", "Save your Name.com Username and API Token first")
		return
	}
	raw, code, err := namecomAPIRequest(r.Context(), cfg.Mode, cfg.Username, tok, http.MethodGet, "/hello", nil)
	if err != nil {
		writeError(w, r, http.StatusBadGateway, "namecom_unreachable", "Could not connect to Name.com: "+err.Error())
		return
	}
	if code < 200 || code >= 300 {
		writeError(w, r, http.StatusBadGateway, "namecom_error", namecomErrMsg(raw, code))
		return
	}
	var hello map[string]any
	_ = json.Unmarshal(raw, &hello)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": fmt.Sprintf("Connected to Name.com (%s mode) as %s!", cfg.Mode, cfg.Username),
		"data":    hello,
	})
}

func buildDomainCandidates(rawQuery string) (exact string, list []string) {
	q := strings.ToLower(strings.TrimSpace(rawQuery))
	q = strings.TrimPrefix(q, "https://")
	q = strings.TrimPrefix(q, "http://")
	q = strings.TrimPrefix(q, "www.")
	q = strings.Split(q, "/")[0]
	q = strings.Trim(q, ".")
	if q == "" {
		return "", nil
	}
	seen := map[string]bool{}
	add := func(d string) {
		if !seen[d] {
			seen[d] = true
			list = append(list, d)
		}
	}
	if strings.Contains(q, ".") {
		parts := strings.SplitN(q, ".", 2)
		if reDomainLabel.MatchString(parts[0]) && len(parts[1]) >= 2 {
			exact = q
			add(q)
		}
		base := parts[0]
		if reDomainLabel.MatchString(base) {
			for _, tld := range defaultTLDs {
				add(base + "." + tld)
			}
		}
	} else if reDomainLabel.MatchString(q) {
		exact = q + ".com"
		for _, tld := range defaultTLDs {
			add(q + "." + tld)
		}
	}
	if len(list) > 10 {
		list = list[:10]
	}
	return exact, list
}

func (a *app) handleNameComSearch(w http.ResponseWriter, r *http.Request) {
	cfg, tok := a.loadNameComConfig()
	if !cfg.Enabled || cfg.Username == "" || tok == "" {
		writeError(w, r, http.StatusBadRequest, "registrar_disabled", "Domain registration via Name.com is not enabled yet by the administrator")
		return
	}
	var body struct {
		Query string `json:"query"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	exact, candidates := buildDomainCandidates(body.Query)
	if len(candidates) == 0 {
		writeError(w, r, http.StatusBadRequest, "validation", "Enter a valid domain name (letters, numbers, hyphens — e.g. myshop.com or myshop)")
		return
	}
	raw, code, err := namecomAPIRequest(r.Context(), cfg.Mode, cfg.Username, tok, http.MethodPost, "/domains:checkAvailability", map[string]any{
		"domainNames": candidates,
	})
	if err != nil {
		writeError(w, r, http.StatusBadGateway, "namecom_unreachable", "Could not reach Name.com API: "+err.Error())
		return
	}
	if code < 200 || code >= 300 {
		writeError(w, r, http.StatusBadGateway, "namecom_error", namecomErrMsg(raw, code))
		return
	}
	var resp struct {
		Results []struct {
			DomainName    string  `json:"domainName"`
			SLD           string  `json:"sld"`
			TLD           string  `json:"tld"`
			Purchasable   bool    `json:"purchasable"`
			Premium       bool    `json:"premium"`
			PurchasePrice float64 `json:"purchasePrice"`
			PurchaseType  string  `json:"purchaseType"`
			RenewalPrice  float64 `json:"renewalPrice"`
		} `json:"results"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		writeError(w, r, http.StatusBadGateway, "namecom_error", "Unexpected response from Name.com")
		return
	}

	actor := userFrom(r.Context())
	isAdmin := actor != nil && actor.Role == RoleSuperAdmin
	out := make([]map[string]any, 0, len(resp.Results))
	for _, item := range resp.Results {
		sellPHP, sellUSD := computeDomainPrices(item.PurchasePrice, cfg)
		renewPHP, renewUSD := computeDomainPrices(item.RenewalPrice, cfg)
		row := map[string]any{
			"domain":      item.DomainName,
			"available":   item.Purchasable,
			"premium":     item.Premium,
			"price_php":   sellPHP,
			"price_usd":   sellUSD,
			"renewal_php": renewPHP,
			"renewal_usd": renewUSD,
			"exact":       strings.EqualFold(item.DomainName, exact),
		}
		if isAdmin {
			row["wholesale_usd"] = item.PurchasePrice
			row["wholesale_php"] = math.Round(item.PurchasePrice * cfg.USDToPHP)
		}
		out = append(out, row)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i]["exact"].(bool) != out[j]["exact"].(bool) {
			return out[i]["exact"].(bool)
		}
		if out[i]["available"].(bool) != out[j]["available"].(bool) {
			return out[i]["available"].(bool)
		}
		return fmt.Sprint(out[i]["domain"]) < fmt.Sprint(out[j]["domain"])
	})

	writeJSON(w, http.StatusOK, map[string]any{
		"data": map[string]any{
			"mode":    cfg.Mode,
			"results": out,
		},
	})
}

func (a *app) handleListDomainOrders(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	all := a.store.Resources("domain_orders")
	out := make([]map[string]any, 0, len(all))
	for _, rec := range all {
		if actor.Role != RoleSuperAdmin && rec.OwnerID != actor.ID {
			continue
		}
		row := map[string]any{"id": rec.ID, "created_at": rec.CreatedAt}
		for k, v := range rec.Fields {
			row[k] = v
		}
		out = append(out, row)
	}
	sort.Slice(out, func(i, j int) bool {
		return fmt.Sprint(out[i]["created_at"]) > fmt.Sprint(out[j]["created_at"])
	})
	writeJSON(w, http.StatusOK, map[string]any{"data": out})
}

func (a *app) handleCreateDomainOrder(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	cfg, tok := a.loadNameComConfig()
	if !cfg.Enabled || cfg.Username == "" || tok == "" {
		writeError(w, r, http.StatusBadRequest, "registrar_disabled", "Domain registration via Name.com is not enabled")
		return
	}
	var body struct {
		Domain        string `json:"domain"`
		Years         int    `json:"years"`
		PaymentMethod string `json:"payment_method"`
		ReferenceNo   string `json:"reference_no"`
		Notes         string `json:"notes"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	dom := strings.ToLower(strings.TrimSpace(body.Domain))
	if !strings.Contains(dom, ".") || len(dom) < 4 || len(dom) > 253 {
		writeError(w, r, http.StatusBadRequest, "validation", "Invalid domain name")
		return
	}
	years := body.Years
	if years < 1 || years > 5 {
		years = 1
	}
	ref := strings.TrimSpace(body.ReferenceNo)
	if ref == "" {
		writeError(w, r, http.StatusBadRequest, "validation", "Enter your GCash / Maya / Bank payment reference number")
		return
	}
	method := strings.TrimSpace(body.PaymentMethod)
	if method == "" {
		method = "GCash"
	}

	// Re-verify live availability & wholesale price on Name.com
	raw, code, err := namecomAPIRequest(r.Context(), cfg.Mode, cfg.Username, tok, http.MethodPost, "/domains:checkAvailability", map[string]any{
		"domainNames": []string{dom},
	})
	if err != nil || code < 200 || code >= 300 {
		writeError(w, r, http.StatusBadGateway, "namecom_error", "Could not verify domain availability: "+namecomErrMsg(raw, code))
		return
	}
	var check struct {
		Results []struct {
			DomainName    string  `json:"domainName"`
			Purchasable   bool    `json:"purchasable"`
			PurchasePrice float64 `json:"purchasePrice"`
			RenewalPrice  float64 `json:"renewalPrice"`
		} `json:"results"`
	}
	_ = json.Unmarshal(raw, &check)
	if len(check.Results) == 0 || !check.Results[0].Purchasable {
		writeError(w, r, http.StatusConflict, "unavailable", dom+" is no longer available for registration")
		return
	}
	res0 := check.Results[0]
	wholesaleUSD := res0.PurchasePrice
	if years > 1 && res0.RenewalPrice > 0 {
		wholesaleUSD = res0.PurchasePrice + float64(years-1)*res0.RenewalPrice
	}
	sellPHP, sellUSD := computeDomainPrices(wholesaleUSD, cfg)

	rec := a.store.CreateResource("domain_orders", Resource{
		OrganizationID: actor.OrganizationID,
		OwnerID:        actor.ID,
		Fields: map[string]any{
			"domain":         dom,
			"years":          years,
			"customer_name":  actor.Name,
			"customer_email": actor.Email,
			"wholesale_usd":  math.Round(wholesaleUSD*100) / 100,
			"price_php":      sellPHP,
			"price_usd":      sellUSD,
			"payment_method": method,
			"reference_no":   ref,
			"notes":          strings.TrimSpace(body.Notes),
			"status":         "pending",
			"mode":           cfg.Mode,
		},
	})
	a.recordAudit(actor, "domains.order.create", dom, fmt.Sprintf("%s (%dy, ₱%.0f, ref: %s)", dom, years, sellPHP, ref), clientIP(r))
	a.notifyAdminsAsync("billing",
		fmt.Sprintf("New Domain Order: %s (₱%.0f)", dom, sellPHP),
		fmt.Sprintf("Customer: %s (%s)\nDomain: %s (%d yr)\nMethod: %s · Ref: %s\nApprove & Auto-Register in Domains → Buy a Domain.",
			actor.Name, actor.Email, dom, years, method, ref))

	writeJSON(w, http.StatusCreated, map[string]any{
		"ok":      true,
		"message": fmt.Sprintf("Domain order for %s submitted! Once the admin verifies your payment, it will be registered automatically.", dom),
		"data":    publicResource(rec),
	})
}

func (a *app) registerDomainOnNameCom(ctx context.Context, cfg namecomStoredConfig, tok, dom string, years int, purchasePrice float64) (orderID string, expireDate string, err error) {
	domObj := map[string]any{"domainName": dom}
	if cfg.DefaultNameservers != "" {
		ns := []string{}
		for _, p := range strings.Split(cfg.DefaultNameservers, ",") {
			if s := strings.TrimSpace(p); s != "" {
				ns = append(ns, s)
			}
		}
		if len(ns) > 0 {
			domObj["nameservers"] = ns
		}
	}
	payload := map[string]any{
		"domain": domObj,
		"years":  years,
	}
	if purchasePrice > 0 {
		payload["purchasePrice"] = purchasePrice
	}
	raw, code, reqErr := namecomAPIRequest(ctx, cfg.Mode, cfg.Username, tok, http.MethodPost, "/domains", payload)
	if reqErr != nil {
		return "", "", reqErr
	}
	if code < 200 || code >= 300 {
		return "", "", fmt.Errorf("%s", namecomErrMsg(raw, code))
	}
	var resp struct {
		Order  int64 `json:"order"`
		Domain struct {
			DomainName string `json:"domainName"`
			ExpireDate string `json:"expireDate"`
		} `json:"domain"`
	}
	_ = json.Unmarshal(raw, &resp)
	return fmt.Sprintf("%d", resp.Order), resp.Domain.ExpireDate, nil
}

func (a *app) handleApproveDomainOrder(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	id := r.PathValue("id")

	domainOrderMu.Lock()
	rec, ok := a.store.Resource("domain_orders", id)
	if !ok {
		domainOrderMu.Unlock()
		writeError(w, r, http.StatusNotFound, "not_found", "Domain order not found")
		return
	}
	if fieldStr(*rec, "status") != "pending" {
		domainOrderMu.Unlock()
		writeError(w, r, http.StatusConflict, "already_processed", "This domain order is already "+fieldStr(*rec, "status"))
		return
	}
	cfg, tok := a.loadNameComConfig()
	if !cfg.Enabled || cfg.Username == "" || tok == "" {
		domainOrderMu.Unlock()
		writeError(w, r, http.StatusBadRequest, "registrar_disabled", "Name.com API is not configured")
		return
	}
	// Mark as registering atomically before calling Name.com to prevent double-charge on concurrent clicks
	_, _ = a.store.UpdateResource("domain_orders", id, map[string]any{"status": "registering"})
	domainOrderMu.Unlock()

	dom := fieldStr(*rec, "domain")
	years := int(fieldFloat(*rec, "years"))
	if years < 1 {
		years = 1
	}
	wholesaleUSD := fieldFloat(*rec, "wholesale_usd")
	priceGuard := wholesaleUSD
	if years > 1 {
		// Multi-year pricing on Name.com may differ slightly from 1yr+renewal estimate
		priceGuard = 0
	}
	orderID, expireDate, err := a.registerDomainOnNameCom(r.Context(), cfg, tok, dom, years, priceGuard)
	if err != nil {
		// Revert back to pending so admin can retry after fixing Name.com balance/issue
		_, _ = a.store.UpdateResource("domain_orders", id, map[string]any{"status": "pending"})
		writeError(w, r, http.StatusBadGateway, "namecom_register_failed", "Name.com registration failed: "+err.Error())
		return
	}

	_, _ = a.store.UpdateResource("domain_orders", id, map[string]any{
		"status":           "registered",
		"namecom_order_id": orderID,
		"expire_date":      expireDate,
		"reviewed_by":      actor.Email,
		"reviewed_at":      time.Now().UTC().Format(time.RFC3339),
	})

	// Record profit (Sell PHP - Wholesale PHP) in profit_ledger
	if target, found := a.store.UserByID(rec.OwnerID); found {
		sellPHP := fieldFloat(*rec, "price_php")
		costPHP := math.Round(wholesaleUSD * cfg.USDToPHP)
		netPHP := math.Max(0, sellPHP-costPHP)
		if netPHP > 0 {
			a.recordPaymentProfit(target, netPHP, "Domain: "+dom, "dom:"+id, true)
		}
		a.notifyUserChannelsAsync(target.ID, "billing",
			"Domain Registered: "+dom,
			fmt.Sprintf("Your domain %s (%d yr) has been approved and registered via Name.com!\nOrder #: %s\nExpires: %s",
				dom, years, orderID, expireDate))
	}

	a.recordAudit(actor, "domains.order.approve", dom, fmt.Sprintf("Registered %s on Name.com (order #%s)", dom, orderID), clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": fmt.Sprintf("Domain %s registered successfully on Name.com (Order #%s)!", dom, orderID),
	})
}

func (a *app) handleRejectDomainOrder(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	id := r.PathValue("id")
	rec, ok := a.store.Resource("domain_orders", id)
	if !ok {
		writeError(w, r, http.StatusNotFound, "not_found", "Domain order not found")
		return
	}
	if fieldStr(*rec, "status") != "pending" {
		writeError(w, r, http.StatusConflict, "already_processed", "This domain order is already "+fieldStr(*rec, "status"))
		return
	}
	var body struct {
		Note string `json:"note"`
	}
	_ = decodeJSON(w, r, &body)
	_, _ = a.store.UpdateResource("domain_orders", id, map[string]any{
		"status":      "rejected",
		"admin_note":  strings.TrimSpace(body.Note),
		"reviewed_by": actor.Email,
		"reviewed_at": time.Now().UTC().Format(time.RFC3339),
	})
	a.recordAudit(actor, "domains.order.reject", fieldStr(*rec, "domain"), strings.TrimSpace(body.Note), clientIP(r))
	a.notifyUserChannelsAsync(rec.OwnerID, "billing",
		"Domain Order Rejected: "+fieldStr(*rec, "domain"),
		"Reason: "+strings.TrimSpace(body.Note))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": "Domain order rejected.",
	})
}

func (a *app) handleDirectRegisterDomain(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	cfg, tok := a.loadNameComConfig()
	if !cfg.Enabled || cfg.Username == "" || tok == "" {
		writeError(w, r, http.StatusBadRequest, "registrar_disabled", "Name.com API is not configured")
		return
	}
	var body struct {
		Domain        string  `json:"domain"`
		Years         int     `json:"years"`
		PurchasePrice float64 `json:"purchase_price"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	dom := strings.ToLower(strings.TrimSpace(body.Domain))
	if !strings.Contains(dom, ".") || strings.ContainsAny(dom, " /\\?#") || len(dom) < 4 || len(dom) > 253 {
		writeError(w, r, http.StatusBadRequest, "validation", "Invalid domain name")
		return
	}
	if math.IsNaN(body.PurchasePrice) || math.IsInf(body.PurchasePrice, 0) || body.PurchasePrice < 0 {
		writeError(w, r, http.StatusBadRequest, "validation", "Invalid purchase price")
		return
	}
	years := body.Years
	if years < 1 || years > 5 {
		years = 1
	}
	orderID, expireDate, err := a.registerDomainOnNameCom(r.Context(), cfg, tok, dom, years, body.PurchasePrice)
	if err != nil {
		writeError(w, r, http.StatusBadGateway, "namecom_register_failed", "Name.com registration failed: "+err.Error())
		return
	}
	a.store.CreateResource("domain_orders", Resource{
		OrganizationID: actor.OrganizationID,
		OwnerID:        actor.ID,
		Fields: map[string]any{
			"domain":           dom,
			"years":            years,
			"customer_name":    actor.Name,
			"customer_email":   actor.Email,
			"wholesale_usd":    body.PurchasePrice,
			"price_php":        math.Round(body.PurchasePrice * cfg.USDToPHP),
			"price_usd":        body.PurchasePrice,
			"payment_method":   "Admin Direct (Name.com Balance)",
			"reference_no":     "namecom-" + orderID,
			"status":           "registered",
			"namecom_order_id": orderID,
			"expire_date":      expireDate,
			"reviewed_by":      actor.Email,
			"reviewed_at":      time.Now().UTC().Format(time.RFC3339),
			"mode":             cfg.Mode,
		},
	})
	a.recordAudit(actor, "domains.namecom.direct_register", dom, fmt.Sprintf("Admin registered %s (order #%s)", dom, orderID), clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": fmt.Sprintf("Registered %s on Name.com (Order #%s, expires %s)!", dom, orderID, expireDate),
	})
}
