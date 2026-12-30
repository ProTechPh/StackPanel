// SPDX-License-Identifier: AGPL-3.0-only
package main

// v0.3.0 endpoints: accounts (customers/resellers), plans + quotas,
// subdomains/addon/alias/redirect domains, WordPress one-click, per-site
// PHP settings, password change, panel hostname/SSL, logs + usage.

import (
	"context"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var regexpAdminUser = regexp.MustCompile(`^[A-Za-z0-9._@-]{1,60}$`)

// --- Ownership / isolation ---
// super_admin: everything. reseller: self + own customers + their resources.
// customer: only own resources (OwnerID == self). Legacy v0.2 resources with
// no OwnerID belong to the org admin/reseller, never to a customer.

func (a *app) isOwnCustomer(actor *User, ownerID string) bool {
	if ownerID == actor.ID {
		return true
	}
	if actor.Role == RoleReseller {
		if u, ok := a.store.UserByID(ownerID); ok && u.ParentID == actor.ID {
			return true
		}
	}
	return false
}

func (a *app) canAccessOwner(actor *User, orgID, ownerID string) bool {
	if actor.Role == RoleSuperAdmin {
		return true
	}
	if !canAccessOrg(actor, orgID) {
		return false
	}
	if actor.Role == RoleCustomer {
		return ownerID == actor.ID
	}
	// reseller
	if ownerID == "" {
		return true // legacy org resource
	}
	return a.isOwnCustomer(actor, ownerID)
}

func (a *app) canAccessWebsite(actor *User, w Website) bool {
	return a.canAccessOwner(actor, w.OrganizationID, w.OwnerID)
}

// resolveOwner validates an owner_id assignment for create operations.
func (a *app) resolveOwner(w http.ResponseWriter, r *http.Request, requested string) (string, bool) {
	actor := userFrom(r.Context())
	if actor.Role == RoleCustomer {
		return actor.ID, true
	}
	if requested == "" {
		return actor.ID, true
	}
	target, ok := a.store.UserByID(requested)
	if !ok {
		writeError(w, r, http.StatusBadRequest, "validation", "owner_id user does not exist")
		return "", false
	}
	if actor.Role == RoleReseller && target.ID != actor.ID && target.ParentID != actor.ID {
		writeError(w, r, http.StatusForbidden, "forbidden", "You can only assign resources to your own customers")
		return "", false
	}
	if target.Status == "suspended" {
		writeError(w, r, http.StatusBadRequest, "validation", "That account is suspended")
		return "", false
	}
	return target.ID, true
}

// resellerPoolFor returns the governing reseller (either owner itself or its
// parent reseller) and the set of all account IDs sharing that reseller's
// wholesale resource pool.
func (a *app) resellerPoolFor(owner *User) (*User, map[string]bool) {
	var reseller *User
	if owner.Role == RoleReseller {
		reseller = owner
	} else if owner.ParentID != "" {
		if p, ok := a.store.UserByID(owner.ParentID); ok && p.Role == RoleReseller {
			reseller = p
		}
	}
	if reseller == nil {
		return nil, nil
	}
	pool := map[string]bool{reseller.ID: true}
	for _, u := range a.store.Users() {
		if u.ParentID == reseller.ID {
			pool[u.ID] = true
		}
	}
	return reseller, pool
}

func (a *app) countResourcesForOwners(owners map[string]bool, kind string) int {
	n := 0
	switch kind {
	case "websites":
		for _, s := range a.store.Websites() {
			if owners[s.OwnerID] && s.Kind != "redirect" {
				n++
			}
		}
	case "apps":
		for _, res := range a.store.Resources("apps") {
			if owners[res.OwnerID] {
				n++
			}
		}
	case "databases":
		for _, res := range a.store.Resources("databases") {
			if owners[res.OwnerID] {
				n++
			}
		}
	case "email":
		for _, res := range a.store.Resources("mailboxes") {
			if owners[res.OwnerID] {
				n++
			}
		}
	}
	return n
}

// quotaCheck enforces plan count quotas for the owner (0 = unlimited) AND
// pooled wholesale quotas for reseller-managed accounts.
func (a *app) quotaCheck(ownerID, kind string) error {
	owner, ok := a.store.UserByID(ownerID)
	if !ok || owner.Role == RoleSuperAdmin {
		return nil
	}
	if owner.Status == "suspended" || a.isAccountBillingSuspended(ownerID) {
		return fmt.Errorf("account is suspended or past due — please settle payment via Billing & Payments before creating new %s", kind)
	}
	// Check parent reseller status & pooled wholesale limits
	if reseller, pool := a.resellerPoolFor(owner); reseller != nil {
		if reseller.Status == "suspended" || a.isAccountBillingSuspended(reseller.ID) {
			return fmt.Errorf("reseller account is suspended or past due — please renew the reseller plan before creating new %s", kind)
		}
		if rPlan, ok := a.store.Plan(reseller.PlanID); ok {
			var rLimit int
			switch kind {
			case "websites":
				rLimit = rPlan.MaxWebsites
			case "apps":
				rLimit = rPlan.MaxApps
			case "databases":
				rLimit = rPlan.MaxDatabases
			case "email":
				rLimit = rPlan.MaxEmail
			}
			if rLimit > 0 {
				pooled := a.countResourcesForOwners(pool, kind)
				if pooled >= rLimit {
					return fmt.Errorf("reseller plan %q pool limit reached (%d/%d %s across reseller & customers). Upgrade the reseller plan", rPlan.Name, pooled, rLimit, kind)
				}
			}
		}
	}
	if owner.PlanID == "" {
		return nil
	}
	plan, ok := a.store.Plan(owner.PlanID)
	if !ok {
		return nil
	}
	ownSet := map[string]bool{ownerID: true}
	switch kind {
	case "websites":
		if plan.MaxWebsites > 0 {
			if n := a.countResourcesForOwners(ownSet, "websites"); n >= plan.MaxWebsites {
				return fmt.Errorf("plan %q allows %d website(s); this account already has %d. Upgrade the plan or delete a website", plan.Name, plan.MaxWebsites, n)
			}
		}
	case "apps":
		if plan.MaxApps > 0 {
			if n := a.countResourcesForOwners(ownSet, "apps"); n >= plan.MaxApps {
				return fmt.Errorf("plan %q allows %d app(s); this account already has %d. Upgrade the plan or delete an app", plan.Name, plan.MaxApps, n)
			}
		}
	case "databases":
		if plan.MaxDatabases > 0 {
			if n := a.countResourcesForOwners(ownSet, "databases"); n >= plan.MaxDatabases {
				return fmt.Errorf("plan %q allows %d database(s); this account already has %d", plan.Name, plan.MaxDatabases, n)
			}
		}
	case "email":
		if plan.MaxEmail > 0 {
			if n := a.countResourcesForOwners(ownSet, "email"); n >= plan.MaxEmail {
				return fmt.Errorf("plan %q allows %d mailbox(es); this account already has %d", plan.Name, plan.MaxEmail, n)
			}
		}
	}
	return nil
}

// diskQuotaCheck enforces the owner's hosting plan DiskMB limit (0 = unlimited)
// AND the governing reseller's pooled DiskMB limit before accepting a file upload.
func (a *app) diskQuotaCheck(ownerID string, addBytes int64) error {
	owner, ok := a.store.UserByID(ownerID)
	if !ok || owner.Role == RoleSuperAdmin {
		return nil
	}
	addMB := (addBytes + (1<<20) - 1) >> 20 // ceil to MB
	if reseller, pool := a.resellerPoolFor(owner); reseller != nil {
		if rPlan, ok := a.store.Plan(reseller.PlanID); ok && rPlan.DiskMB > 0 {
			pooledMB := a.diskMBForOwners(pool)
			if pooledMB+addMB > rPlan.DiskMB {
				return fmt.Errorf("reseller plan %q disk pool limit reached (%d/%d MB across reseller & customers). Upgrade the reseller plan", rPlan.Name, pooledMB, rPlan.DiskMB)
			}
		}
	}
	if owner.PlanID == "" {
		return nil
	}
	plan, ok := a.store.Plan(owner.PlanID)
	if !ok || plan.DiskMB <= 0 {
		return nil
	}
	usedMB := a.diskMBForOwners(map[string]bool{ownerID: true})
	if usedMB+addMB > plan.DiskMB {
		return fmt.Errorf("plan %q allows %d MB of disk; this account is using %d MB. Upgrade the plan or free up space", plan.Name, plan.DiskMB, usedMB)
	}
	return nil
}

func publicUser(u *User) map[string]any {
	return map[string]any{
		"id": u.ID, "organization_id": u.OrganizationID, "parent_id": u.ParentID,
		"plan_id": u.PlanID, "billing_cycle": u.BillingCycle, "expires_at": u.ExpiresAt,
		"custom_role_id": u.CustomRoleID, "status": u.Status, "email": u.Email, "name": u.Name,
		"role": u.Role, "must_change_password": u.MustChangePassword, "totp_enabled": u.TOTPEnabled,
		"created_at": u.CreatedAt, "updated_at": u.UpdatedAt,
	}
}

// --- Accounts ---

func (a *app) visibleAccounts(actor *User) []*User {
	var out []*User
	for _, u := range a.store.Users() {
		switch actor.Role {
		case RoleSuperAdmin:
			out = append(out, u)
		case RoleReseller:
			if u.ID == actor.ID || u.ParentID == actor.ID {
				out = append(out, u)
			}
		default:
			if u.ID == actor.ID {
				out = append(out, u)
			}
		}
	}
	return out
}

func (a *app) handleListAccounts(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	role := r.URL.Query().Get("role")
	var out []map[string]any
	for _, u := range a.visibleAccounts(actor) {
		if role != "" && string(u.Role) != role {
			continue
		}
		m := publicUser(u)
		// Usage counts for the accounts table.
		webs, dbs := 0, 0
		for _, s := range a.store.Websites() {
			if s.OwnerID == u.ID {
				webs++
			}
		}
		for _, res := range a.store.Resources("databases") {
			if res.OwnerID == u.ID {
				dbs++
			}
		}
		m["websites_count"], m["databases_count"] = webs, dbs
		out = append(out, m)
	}
	listResponse(w, r, out)
}

func (a *app) handleCreateAccount(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	var body struct {
		Name     string `json:"name"`
		Email    string `json:"email"`
		Password string `json:"password"`
		Role         string `json:"role"`
		PlanID       string `json:"plan_id"`
		BillingCycle string `json:"billing_cycle"` // monthly | yearly
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	body.Email = strings.ToLower(strings.TrimSpace(body.Email))
	if body.Name == "" || !emailRe.MatchString(body.Email) {
		writeError(w, r, http.StatusBadRequest, "validation", "name and a valid email are required")
		return
	}
	if body.Role == "" {
		body.Role = "customer"
	}
	if body.Role != "customer" && body.Role != "reseller" {
		writeError(w, r, http.StatusBadRequest, "validation", "role must be customer or reseller")
		return
	}
	if actor.Role == RoleReseller && body.Role != "customer" {
		writeError(w, r, http.StatusForbidden, "forbidden", "Resellers can only create customer accounts")
		return
	}
	if actor.Role == RoleReseller && (actor.Status == "suspended" || a.isAccountBillingSuspended(actor.ID)) {
		writeError(w, r, http.StatusForbidden, "account_suspended", "Your reseller account is suspended or past due — renew your plan in Billing & Payments before creating new customers")
		return
	}
	if actor.Role == RoleReseller && actor.PlanID != "" {
		if rPlan, ok := a.store.Plan(actor.PlanID); ok && rPlan.MaxCustomers > 0 {
			owned := 0
			for _, u := range a.store.Users() {
				if u.ParentID == actor.ID {
					owned++
				}
			}
			if owned >= rPlan.MaxCustomers {
				writeError(w, r, http.StatusForbidden, "quota_exceeded",
					fmt.Sprintf("plan %q allows %d customer account(s); you already have %d. Upgrade your reseller plan or delete an account", rPlan.Name, rPlan.MaxCustomers, owned))
				return
			}
		}
	}
	if _, exists := a.store.UserByEmail(body.Email); exists {
		writeError(w, r, http.StatusConflict, "conflict", "An account with this email already exists")
		return
	}
	if body.PlanID != "" {
		cPlan, ok := a.store.Plan(body.PlanID)
		if !ok {
			writeError(w, r, http.StatusBadRequest, "validation", "plan_id does not exist")
			return
		}
		if err := a.resellerCanAssignPlan(actor, cPlan); err != nil {
			writeError(w, r, http.StatusForbidden, "plan_limit", err.Error())
			return
		}
	} else {
		body.PlanID = "plan_starter"
	}
	generated := false
	if body.Password == "" {
		body.Password = randomPassword()
		generated = true
	}
	if len(body.Password) < 12 {
		writeError(w, r, http.StatusBadRequest, "validation", "password must be at least 12 characters")
		return
	}
	hash, salt := hashPassword(body.Password)
	parent := ""
	if actor.Role == RoleReseller {
		parent = actor.ID
	}
	cycle := strings.ToLower(strings.TrimSpace(body.BillingCycle))
	if cycle != "yearly" {
		cycle = "monthly"
	}
	now := time.Now().UTC()
	exp := now.AddDate(0, 1, 0)
	if cycle == "yearly" {
		exp = now.AddDate(1, 0, 0)
	}
	u := a.store.CreateUser(&User{
		OrganizationID: actor.OrganizationID, ParentID: parent, PlanID: body.PlanID,
		BillingCycle: cycle, ExpiresAt: exp.Format(time.RFC3339),
		Status: "active", MustChangePassword: generated, Email: body.Email,
		Name: body.Name, Role: Role(body.Role), PasswordHash: hash, Salt: salt,
	})
	a.job(actor.OrganizationID, "account.create", u.Email, "succeeded", "Account created ("+body.Role+")")
	resp := map[string]any{"data": publicUser(u)}
	if generated {
		resp["generated_password"] = body.Password // shown once
	}
	writeJSON(w, http.StatusCreated, resp)
}

func (a *app) accountForActor(w http.ResponseWriter, r *http.Request) (*User, bool) {
	actor := userFrom(r.Context())
	id := r.PathValue("id")
	for _, u := range a.visibleAccounts(actor) {
		if u.ID == id {
			return u, true
		}
	}
	writeError(w, r, http.StatusNotFound, "not_found", "Account not found")
	return nil, false
}

func (a *app) handlePatchAccount(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	target, ok := a.accountForActor(w, r)
	if !ok {
		return
	}
	if actor.Role == RoleCustomer && target.ID != actor.ID {
		writeError(w, r, http.StatusForbidden, "forbidden", "Customers can only edit themselves")
		return
	}
	patch, ok := decodeMap(w, r)
	if !ok {
		return
	}
	clean := map[string]any{}
	if v, ok := patch["name"].(string); ok && v != "" {
		clean["name"] = v
	}
	if actor.Role == RoleSuperAdmin || (actor.Role == RoleReseller && target.ID != actor.ID) {
		if v, ok := patch["plan_id"].(string); ok {
			if v != "" {
				cPlan, exists := a.store.Plan(v)
				if !exists {
					writeError(w, r, http.StatusBadRequest, "validation", "plan_id does not exist")
					return
				}
				if err := a.resellerCanAssignPlan(actor, cPlan); err != nil {
					writeError(w, r, http.StatusForbidden, "plan_limit", err.Error())
					return
				}
			}
			clean["plan_id"] = v
		}
		if v, ok := patch["billing_cycle"].(string); ok {
			vc := strings.ToLower(strings.TrimSpace(v))
			if vc == "monthly" || vc == "yearly" || vc == "custom" || vc == "" {
				clean["billing_cycle"] = vc
			}
		}
		if v, ok := patch["expires_at"].(string); ok {
			vs := strings.TrimSpace(v)
			if vs == "" {
				clean["expires_at"] = ""
			} else if d, err := time.Parse("2006-01-02", vs); err == nil {
				clean["expires_at"] = time.Date(d.Year(), d.Month(), d.Day(), 23, 59, 59, 0, time.UTC).Format(time.RFC3339)
			} else if t, err := time.Parse(time.RFC3339, vs); err == nil {
				clean["expires_at"] = t.UTC().Format(time.RFC3339)
			} else {
				writeError(w, r, http.StatusBadRequest, "validation", "expires_at must be YYYY-MM-DD or RFC3339")
				return
			}
		}
	}
	updated, _ := a.store.UpdateUser(target.ID, clean)
	if _, hasExp := clean["expires_at"]; hasExp {
		a.enforceOverdueAccounts(r.Context())
		if refreshed, ok := a.store.UserByID(target.ID); ok {
			updated = refreshed
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": publicUser(updated)})
}

// suspendAccountResources puts all PHP websites and Apps owned by affected
// accounts into HTTP 503 suspended status (or restores them when suspending=false).
func (a *app) suspendAccountResources(ctx context.Context, affected map[string]bool, suspending bool) (int, int) {
	siteCount, appCount := 0, 0
	newStatus := "active"
	if suspending {
		newStatus = "suspended"
	}
	for _, site := range a.store.Websites() {
		if !affected[site.OwnerID] {
			continue
		}
		if a.prov != nil && site.Kind != "redirect" {
			_ = a.prov.ApplySite(ctx, site.Domain, a.siteOpts(site, suspending))
		}
		_, _ = a.store.UpdateWebsite(site.ID, map[string]any{"status": newStatus})
		siteCount++
	}
	for _, appRes := range a.store.Resources("apps") {
		if !affected[appRes.OwnerID] {
			continue
		}
		if a.prov != nil {
			env, _ := decryptAppEnv(appRes)
			spec := appSpecFromFields(
				fieldStr(appRes, "slug"),
				fieldStr(appRes, "name"),
				fieldStr(appRes, "domain"),
				fieldStr(appRes, "runtime"),
				int(fieldInt(appRes, "port")),
				fieldStr(appRes, "start_preset"),
				env,
			)
			spec.ExtraDomains = fieldStrSlice(appRes, "extra_domains")
			spec.OutputDir = fieldStr(appRes, "output_dir")
			spec.RootDir = fieldStr(appRes, "root_dir")
			spec.Redirects = redirectsFromField(appRes.Fields["redirects"])
			spec.BlockedIPs = fieldStrSlice(appRes, "blocked_ips")
			spec.RateLimit = fieldStr(appRes, "rate_limit")
			spec.CPUPercent = int(fieldInt(appRes, "cpu_percent"))
			spec.MemoryMB = int(fieldInt(appRes, "memory_mb"))
			spec.TasksMax = int(fieldInt(appRes, "tasks_max"))
			if suspending {
				spec.MaintenanceMode = true
				spec.MaintenanceMsg = "This account is suspended due to an overdue invoice."
			} else {
				spec.MaintenanceMode, _ = appRes.Fields["maintenance_mode"].(bool)
				spec.MaintenanceMsg = fieldStr(appRes, "maintenance_msg")
			}
			_ = a.prov.ProvisionApp(ctx, spec)
		}
		a.store.UpdateResource("apps", appRes.ID, map[string]any{"status": newStatus})
		appCount++
	}
	return siteCount, appCount
}

// isAccountBillingSuspended reports whether a non-admin account is past the
// 3-day billing grace period (hosted sites/apps suspended, panel login still
// allowed so the customer can open a billing/support ticket).
func (a *app) isAccountBillingSuspended(ownerID string) bool {
	u, ok := a.store.UserByID(ownerID)
	if !ok || u.Role == RoleSuperAdmin || u.ExpiresAt == "" {
		return false
	}
	exp, err := time.Parse(time.RFC3339, u.ExpiresAt)
	if err != nil {
		return false
	}
	return time.Now().UTC().Sub(exp) > 3*24*time.Hour
}

// enforceOverdueAccounts automatically suspends hosted PHP websites & Apps for
// non-admin accounts that are more than 3 days past their expires_at due date,
// while keeping panel login active so the customer can still open a Billing /
// Support ticket to submit payment proof.
// enforceOverdueAccounts runs on startup and delegates to the provider-scoped
// expiry automation config so Auto-Suspend Overdue & Grace Days toggles are
// strictly respected.
func (a *app) enforceOverdueAccounts(ctx context.Context) {
	_, _ = a.runExpiryAutomationForProvider(ctx, "platform")
	for _, u := range a.store.Users() {
		if u.Role == RoleReseller {
			_, _ = a.runExpiryAutomationForProvider(ctx, u.ID)
		}
	}
}

// handleRenewAccount extends a customer/reseller subscription by +1 month or +1 year
// after payment is received, and automatically reactivates suspended sites & apps.
func (a *app) handleRenewAccount(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	target, ok := a.accountForActor(w, r)
	if !ok {
		return
	}
	if target.Role == RoleSuperAdmin || (actor.Role == RoleReseller && target.ID == actor.ID) {
		writeError(w, r, http.StatusForbidden, "forbidden", "Cannot renew this account")
		return
	}
	var body struct {
		Period string `json:"period"` // monthly | yearly
	}
	_ = decodeJSON(w, r, &body)
	period := strings.ToLower(strings.TrimSpace(body.Period))
	if period != "yearly" {
		period = "monthly"
	}
	now := time.Now().UTC()
	base := now
	if target.ExpiresAt != "" {
		if parsed, err := time.Parse(time.RFC3339, target.ExpiresAt); err == nil && parsed.After(now) {
			base = parsed
		}
	}
	nextExp := base.AddDate(0, 1, 0)
	label := "+1 month"
	if period == "yearly" {
		nextExp = base.AddDate(1, 0, 0)
		label = "+1 year"
	}
	updated, _ := a.store.UpdateUser(target.ID, map[string]any{
		"billing_cycle": period,
		"expires_at":    nextExp.Format(time.RFC3339),
		"status":        "active",
	})
	// Always reactivate any suspended PHP websites & Apps for this account on renewal.
	a.suspendAccountResources(r.Context(), map[string]bool{target.ID: true}, false)
	a.job(actor.OrganizationID, "account.renew", target.Email, "succeeded",
		fmt.Sprintf("Extended %s (new due date: %s)", label, nextExp.Format("2006-01-02")))
	writeJSON(w, http.StatusOK, map[string]any{
		"data":    publicUser(updated),
		"message": fmt.Sprintf("Extended %s by %s — next due date: %s.", target.Email, label, nextExp.Format("Jan 2, 2006")),
	})
}

func (a *app) handleAccountStatus(status string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		actor := userFrom(r.Context())
		target, ok := a.accountForActor(w, r)
		if !ok {
			return
		}
		if target.Role == RoleSuperAdmin {
			writeError(w, r, http.StatusBadRequest, "validation", "The super admin account cannot be suspended")
			return
		}
		if _, ok := a.store.UpdateUser(target.ID, map[string]any{"status": status}); !ok {
			writeError(w, r, http.StatusNotFound, "not_found", "Account not found")
			return
		}
		if status == "suspended" {
			a.sessions.deleteUser(target.ID)
		}
		// Cascade to the account's websites (and a reseller's customers).
		affected := map[string]bool{target.ID: true}
		if target.Role == RoleReseller {
			for _, u := range a.store.Users() {
				if u.ParentID == target.ID {
					affected[u.ID] = true
					if status == "suspended" {
						a.sessions.deleteUser(u.ID)
					}
				}
			}
		}
		// Cascade to the account's websites & apps (skip reactivating sites/apps if
		// the account is still >3 days overdue on billing — only unlock panel login).
		count, appCount := 0, 0
		if status == "suspended" {
			count, appCount = a.suspendAccountResources(r.Context(), affected, true)
		} else {
			toActivate := map[string]bool{}
			for uid := range affected {
				if !a.isAccountBillingSuspended(uid) {
					toActivate[uid] = true
				}
			}
			if len(toActivate) > 0 {
				count, appCount = a.suspendAccountResources(r.Context(), toActivate, false)
			}
		}
		a.job(actor.OrganizationID, "account."+status, target.Email, "succeeded",
			fmt.Sprintf("Account %s; %d website(s) and %d app(s) updated", status, count, appCount))
		updated, _ := a.store.UserByID(target.ID)
		writeJSON(w, http.StatusOK, map[string]any{"data": publicUser(updated),
			"message": fmt.Sprintf("Account %s; %d website(s) and %d app(s) %s", status, count, appCount, status)})
	}
}

// resellerCanAssignPlan prevents a reseller from assigning a customer plan
// whose quotas exceed the reseller's own hosting plan.
func (a *app) resellerCanAssignPlan(actor *User, targetPlan *Plan) error {
	if actor == nil || actor.Role != RoleReseller || actor.PlanID == "" || targetPlan == nil {
		return nil
	}
	rPlan, ok := a.store.Plan(actor.PlanID)
	if !ok {
		return nil
	}
	exceeds := func(rLimit, cLimit int64) bool {
		if rLimit <= 0 {
			return false // reseller itself is unlimited on this axis
		}
		return cLimit <= 0 || cLimit > rLimit
	}
	if exceeds(int64(rPlan.MaxWebsites), int64(targetPlan.MaxWebsites)) ||
		exceeds(int64(rPlan.MaxApps), int64(targetPlan.MaxApps)) ||
		exceeds(rPlan.DiskMB, targetPlan.DiskMB) {
		return fmt.Errorf("plan %q exceeds your reseller plan %q limits", targetPlan.Name, rPlan.Name)
	}
	return nil
}

func (a *app) handleDeleteAccount(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	target, ok := a.accountForActor(w, r)
	if !ok {
		return
	}
	if target.ID == actor.ID || target.Role == RoleSuperAdmin {
		writeError(w, r, http.StatusBadRequest, "validation", "You cannot delete your own / the super admin account")
		return
	}
	for _, site := range a.store.Websites() {
		if site.OwnerID == target.ID {
			writeError(w, r, http.StatusConflict, "conflict", "Account still owns websites — delete or reassign them first")
			return
		}
	}
	for _, appRes := range a.store.Resources("apps") {
		if appRes.OwnerID == target.ID {
			writeError(w, r, http.StatusConflict, "conflict", "Account still owns apps — delete them first")
			return
		}
	}
	if target.Role == RoleReseller {
		for _, u := range a.store.Users() {
			if u.ParentID == target.ID {
				writeError(w, r, http.StatusConflict, "conflict", "Reseller still has customer accounts — delete or reassign them first")
				return
			}
		}
	}
	a.sessions.deleteUser(target.ID)
	a.store.DeleteUser(target.ID)
	a.job(actor.OrganizationID, "account.delete", target.Email, "succeeded", "Account deleted")
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *app) handleResetAccountPassword(w http.ResponseWriter, r *http.Request) {
	target, ok := a.accountForActor(w, r)
	if !ok {
		return
	}
	var body struct {
		Password string `json:"password"`
	}
	_ = decodeJSON(w, r, &body)
	generated := false
	if body.Password == "" {
		body.Password = randomPassword()
		generated = true
	}
	if len(body.Password) < 12 {
		writeError(w, r, http.StatusBadRequest, "validation", "password must be at least 12 characters")
		return
	}
	hash, salt := hashPassword(body.Password)
	a.store.UpdateUser(target.ID, map[string]any{
		"password_hash": hash, "salt": salt, "must_change_password": true})
	a.sessions.deleteUser(target.ID)
	resp := map[string]any{"ok": true, "message": "Password reset; user must change it at next login"}
	if generated {
		resp["generated_password"] = body.Password
	}
	writeJSON(w, http.StatusOK, resp)
}

// --- Plans ---

func (a *app) handleListPlans(w http.ResponseWriter, r *http.Request) {
	listResponse(w, r, a.store.Plans())
}

func (a *app) handleCreatePlan(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	var body struct {
		Name           string `json:"name"`
		DiskMB         int64  `json:"disk_mb"`
		BandwidthMB    int64  `json:"bandwidth_mb"`
		MaxRequests30d int64  `json:"max_requests_30d"`
		MaxWebsites    int    `json:"max_websites"`
		MaxApps        int    `json:"max_apps"`
		MaxDatabases   int    `json:"max_databases"`
		MaxEmail       int    `json:"max_email"`
		MaxBackups      int     `json:"max_backups"`
		AutoBackupLimit int     `json:"auto_backup_limit"`
		MaxCustomers    int     `json:"max_customers"`
		PricePHP        float64 `json:"price_php"`
		PriceUSD        float64 `json:"price_usd"`
		AnnualPricePHP  float64 `json:"annual_price_php"`
		AnnualPriceUSD  float64 `json:"annual_price_usd"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if strings.TrimSpace(body.Name) == "" || body.DiskMB < 0 || body.BandwidthMB < 0 ||
		body.MaxRequests30d < 0 || body.MaxWebsites < 0 || body.MaxApps < 0 ||
		body.MaxDatabases < 0 || body.MaxEmail < 0 || body.MaxBackups < 0 ||
		body.AutoBackupLimit < 0 || body.AutoBackupLimit > 30 || body.MaxCustomers < 0 ||
		body.PricePHP < 0 || body.PriceUSD < 0 || body.AnnualPricePHP < 0 || body.AnnualPriceUSD < 0 {
		writeError(w, r, http.StatusBadRequest, "validation", "name is required, quotas/prices cannot be negative, and auto_backup_limit must be 0-30 (never unlimited)")
		return
	}
	plan := a.store.CreatePlan(Plan{OrganizationID: actor.OrganizationID, Name: body.Name,
		DiskMB: body.DiskMB, BandwidthMB: body.BandwidthMB, MaxRequests30d: body.MaxRequests30d,
		MaxWebsites: body.MaxWebsites, MaxApps: body.MaxApps, MaxDatabases: body.MaxDatabases,
		MaxEmail: body.MaxEmail, MaxBackups: body.MaxBackups, AutoBackupLimit: body.AutoBackupLimit,
		MaxCustomers: body.MaxCustomers,
		PricePHP: body.PricePHP, PriceUSD: body.PriceUSD,
		AnnualPricePHP: body.AnnualPricePHP, AnnualPriceUSD: body.AnnualPriceUSD})
	writeJSON(w, http.StatusCreated, map[string]any{"data": plan})
}

func (a *app) handlePatchPlan(w http.ResponseWriter, r *http.Request) {
	patch, ok := decodeMap(w, r)
	if !ok {
		return
	}
	clean := map[string]any{}
	if v, ok := patch["name"].(string); ok {
		clean["name"] = v
	}
	for _, k := range []string{"disk_mb", "bandwidth_mb", "max_requests_30d"} {
		if v, ok := patch[k].(float64); ok {
			clean[k] = int64(v)
		}
	}
	for _, k := range []string{"max_websites", "max_apps", "max_databases", "max_email", "max_backups", "auto_backup_limit", "max_customers"} {
		if v, ok := patch[k].(float64); ok {
			iv := int(v)
			if k == "auto_backup_limit" && (iv < 0 || iv > 30) {
				writeError(w, r, http.StatusBadRequest, "validation", "auto_backup_limit must be between 0 (disabled) and 30 (never unlimited)")
				return
			}
			clean[k] = iv
		}
	}
	for _, k := range []string{"price_php", "price_usd", "annual_price_php", "annual_price_usd"} {
		if v, ok := patch[k].(float64); ok {
			if v < 0 {
				writeError(w, r, http.StatusBadRequest, "validation", k+" cannot be negative")
				return
			}
			clean[k] = v
		}
	}
	plan, found := a.store.UpdatePlan(r.PathValue("id"), clean)
	if !found {
		writeError(w, r, http.StatusNotFound, "not_found", "Plan not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": plan})
}

func (a *app) handleDeletePlan(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	for _, u := range a.store.Users() {
		if u.PlanID == id {
			writeError(w, r, http.StatusConflict, "conflict", "Plan is assigned to accounts — move them to another plan first")
			return
		}
	}
	if !a.store.DeletePlan(id) {
		writeError(w, r, http.StatusNotFound, "not_found", "Plan not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// --- Password change (self) ---

func (a *app) handleChangePassword(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	var body struct {
		CurrentPassword string `json:"current_password"`
		NewPassword     string `json:"new_password"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if !verifyPassword(body.CurrentPassword, actor.PasswordHash, actor.Salt) {
		writeError(w, r, http.StatusUnauthorized, "invalid_credentials", "Current password is incorrect")
		return
	}
	if len(body.NewPassword) < 12 {
		writeError(w, r, http.StatusBadRequest, "validation", "new password must be at least 12 characters")
		return
	}
	if body.NewPassword == body.CurrentPassword {
		writeError(w, r, http.StatusBadRequest, "validation", "new password must be different from the current one")
		return
	}
	hash, salt := hashPassword(body.NewPassword)
	a.store.UpdateUser(actor.ID, map[string]any{
		"password_hash": hash, "salt": salt, "must_change_password": false})
	a.sessions.deleteUserExcept(actor.ID, bearerToken(r))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "message": "Password changed. Other sessions were signed out."})
}

// --- Site options helper ---

func (a *app) siteOpts(site Website, suspended bool) SiteOpts {
	return SiteOpts{
		Aliases: site.Aliases, IncludeWWW: site.Kind == "primary" || site.Kind == "addon" || site.Kind == "",
		RedirectTo: site.RedirectTo, RedirectCode: site.RedirectCode, Suspended: suspended,
		PHP:        a.effectivePHPSettings(site),
		PHPVersion: site.PHPVersion,
	}
}

// --- Domains: subdomains / addon / alias / redirect ---

// websiteNameConflict reports whether domain (plus its www. form
// when the new vhost will claim it) collides with any existing
// website's server_name set: its domain, its www. form for
// primary/addon sites, or any alias. Without the alias/www checks
// a second tenant could create a site/alias for a name another
// vhost already serves, producing duplicate nginx server_name
// entries (first vhost wins, the new site silently never serves).
func (a *app) websiteNameConflict(domain string, includeWWW bool) (string, bool) {
	wanted := map[string]bool{domain: true}
	if includeWWW && !strings.HasPrefix(domain, "www.") {
		wanted["www."+domain] = true
	}
	for _, existing := range a.store.Websites() {
		names := []string{existing.Domain}
		if (existing.Kind == "primary" || existing.Kind == "addon" || existing.Kind == "") &&
			!strings.HasPrefix(existing.Domain, "www.") {
			names = append(names, "www."+existing.Domain)
		}
		names = append(names, existing.Aliases...)
		for _, n := range names {
			if wanted[strings.ToLower(n)] {
				return existing.Domain, true
			}
		}
	}
	return "", false
}

func (a *app) createSiteRecord(w http.ResponseWriter, r *http.Request, domain, kind, ownerID, parentID string, extra Website) (Website, bool) {
	actor := userFrom(r.Context())
	if conflictWith, conflict := a.websiteNameConflict(domain, kind == "primary" || kind == "addon" || kind == ""); conflict {
		writeError(w, r, http.StatusConflict, "conflict", "Domain "+domain+" already exists in the panel (website/alias of "+conflictWith+")")
		return Website{}, false
	}
	if kind != "redirect" {
		if err := a.quotaCheck(ownerID, "websites"); err != nil {
			writeError(w, r, http.StatusForbidden, "quota_exceeded", err.Error())
			return Website{}, false
		}
	}
	site := extra
	site.OrganizationID, site.OwnerID, site.Domain = actor.OrganizationID, ownerID, domain
	site.Kind, site.ParentID, site.Status = kind, parentID, "active"
	if site.PHPVersion == "" {
		site.PHPVersion = "8.3"
		if a.prov != nil {
			site.PHPVersion = a.prov.defaultPHPVersion()
		}
	}
	if !phpVersionRe.MatchString(site.PHPVersion) {
		writeError(w, r, http.StatusBadRequest, "validation",
			"php_version must look like 8.2, 8.3 or 8.4")
		return Website{}, false
	}
	if site.ServerID == "" {
		site.ServerID = "srv_local"
		for _, srv := range a.store.Servers() {
			if canAccessOrg(actor, srv.OrganizationID) {
				site.ServerID = srv.ID
				break
			}
		}
	}
	if a.prov != nil {
		if err := a.prov.ApplySite(r.Context(), domain, a.siteOpts(site, false)); err != nil {
			a.job(actor.OrganizationID, "website.create", domain, "failed", err.Error())
			// 500, not 502 (see handleCreateWebsite): local
			// provisioning failure, already rolled back.
			writeError(w, r, http.StatusInternalServerError, "provision_failed",
				"Website creation failed: "+err.Error())
			return Website{}, false
		}
		site.DocumentRoot = a.prov.docRoot(domain)
	} else {
		site.DocumentRoot = "/var/www/" + domain + "/public_html"
	}
	created := a.store.CreateWebsite(site)
	created2, _ := a.store.UpdateWebsite(created.ID, map[string]any{"status": "active"})
	return *created2, true
}

func (a *app) handleCreateSubdomain(w http.ResponseWriter, r *http.Request) {
	parent, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	var body struct {
		Subdomain string `json:"subdomain"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	label := strings.ToLower(strings.TrimSpace(body.Subdomain))
	domain := label
	if !strings.Contains(label, ".") {
		domain = label + "." + parent.Domain
	}
	if !validDomain(domain) || !strings.HasSuffix(domain, "."+parent.Domain) {
		writeError(w, r, http.StatusBadRequest, "validation", "Enter a subdomain label like blog (creates blog."+parent.Domain+")")
		return
	}
	site, ok := a.createSiteRecord(w, r, domain, "subdomain", parent.OwnerID, parent.ID, Website{ServerID: parent.ServerID})
	if !ok {
		return
	}
	a.job(site.OrganizationID, "subdomain.create", domain, "succeeded", "Subdomain created with its own document root")
	writeJSON(w, http.StatusCreated, map[string]any{"data": site,
		"message": "Subdomain " + domain + " created. Add a DNS A record for it pointing to this server."})
}

func (a *app) handleCreateDomain(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	var body struct {
		Domain       string `json:"domain"`
		Kind         string `json:"kind"` // addon, alias, redirect
		WebsiteID    string `json:"website_id"`
		RedirectTo   string `json:"redirect_to"`
		RedirectCode int    `json:"redirect_code"`
		OwnerID      string `json:"owner_id"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	body.Domain = strings.ToLower(strings.TrimSpace(body.Domain))
	if !validDomain(body.Domain) {
		writeError(w, r, http.StatusBadRequest, "validation", "Enter a valid domain like example.com")
		return
	}
	if body.Kind == "" {
		body.Kind = "addon"
	}
	switch body.Kind {
	case "addon":
		ownerID, ok := a.resolveOwner(w, r, body.OwnerID)
		if !ok {
			return
		}
		site, ok := a.createSiteRecord(w, r, body.Domain, "addon", ownerID, "", Website{})
		if !ok {
			return
		}
		a.job(site.OrganizationID, "domain.addon", body.Domain, "succeeded", "Addon domain created")
		writeJSON(w, http.StatusCreated, map[string]any{"data": site, "message": "Addon domain " + body.Domain + " created with its own website."})
	case "alias":
		if body.WebsiteID == "" {
			writeError(w, r, http.StatusBadRequest, "validation", "website_id is required for an alias")
			return
		}
		// Resolve target with isolation.
		var target *Website
		for _, s := range a.store.Websites() {
			if s.ID == body.WebsiteID && a.canAccessWebsite(actor, s) {
				cp := s
				target = &cp
			}
		}
		if target == nil {
			writeError(w, r, http.StatusNotFound, "not_found", "Website not found")
			return
		}
		if conflictWith, conflict := a.websiteNameConflict(body.Domain, false); conflict {
			writeError(w, r, http.StatusConflict, "conflict", "Domain already exists as a website/alias of "+conflictWith)
			return
		}
		aliases := append(append([]string{}, target.Aliases...), body.Domain)
		if a.prov != nil {
			opts := a.siteOpts(*target, target.Status == "suspended")
			opts.Aliases = aliases
			if err := a.prov.ApplySite(r.Context(), target.Domain, opts); err != nil {
				writeError(w, r, http.StatusBadGateway, "provision_failed", err.Error())
				return
			}
		}
		updated, _ := a.store.UpdateWebsite(target.ID, map[string]any{"aliases": aliases})
		a.job(target.OrganizationID, "domain.alias", body.Domain, "succeeded", "Alias added to "+target.Domain)
		writeJSON(w, http.StatusCreated, map[string]any{"data": updated,
			"message": body.Domain + " now serves the same website as " + target.Domain + ". Point its DNS A record to this server."})
	case "redirect":
		to := strings.TrimSpace(body.RedirectTo)
		if !strings.HasPrefix(to, "http://") && !strings.HasPrefix(to, "https://") {
			writeError(w, r, http.StatusBadRequest, "validation", "redirect_to must start with http:// or https://")
			return
		}
		if body.RedirectCode != 301 && body.RedirectCode != 302 {
			body.RedirectCode = 301
		}
		ownerID, ok := a.resolveOwner(w, r, body.OwnerID)
		if !ok {
			return
		}
		site, ok := a.createSiteRecord(w, r, body.Domain, "redirect", ownerID, "",
			Website{RedirectTo: to, RedirectCode: body.RedirectCode})
		if !ok {
			return
		}
		a.job(site.OrganizationID, "domain.redirect", body.Domain, "succeeded",
			fmt.Sprintf("Redirect %d to %s", body.RedirectCode, to))
		writeJSON(w, http.StatusCreated, map[string]any{"data": site,
			"message": fmt.Sprintf("%s redirects (%d) to %s", body.Domain, body.RedirectCode, to)})
	default:
		writeError(w, r, http.StatusBadRequest, "validation", "kind must be addon, alias or redirect")
	}
}

func (a *app) handleListDomains(w http.ResponseWriter, r *http.Request) {
	actor := userFrom(r.Context())
	var out []Website
	for _, s := range a.store.Websites() {
		if a.canAccessWebsite(actor, s) {
			out = append(out, s)
		}
	}
	listResponse(w, r, out)
}

func (a *app) handleDeleteAlias(w http.ResponseWriter, r *http.Request) {
	site, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	alias := strings.ToLower(r.PathValue("alias"))
	var aliases []string
	found := false
	for _, al := range site.Aliases {
		if al == alias {
			found = true
			continue
		}
		aliases = append(aliases, al)
	}
	if !found {
		writeError(w, r, http.StatusNotFound, "not_found", "Alias not found")
		return
	}
	if a.prov != nil {
		opts := a.siteOpts(*site, site.Status == "suspended")
		opts.Aliases = aliases
		if err := a.prov.ApplySite(r.Context(), site.Domain, opts); err != nil {
			writeError(w, r, http.StatusBadGateway, "provision_failed", err.Error())
			return
		}
	}
	updated, _ := a.store.UpdateWebsite(site.ID, map[string]any{"aliases": aliases})
	writeJSON(w, http.StatusOK, map[string]any{"data": updated, "message": "Alias removed"})
}

// --- WordPress one-click ---

func (a *app) handleInstallWordPress(w http.ResponseWriter, r *http.Request) {
	site, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	var body struct {
		Title         string `json:"title"`
		AdminUser     string `json:"admin_user"`
		AdminEmail    string `json:"admin_email"`
		AdminPassword string `json:"admin_password"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if body.Title == "" {
		body.Title = site.Domain
	}
	if body.AdminUser == "" {
		body.AdminUser = "admin"
	}
	if !regexpAdminUser.MatchString(body.AdminUser) {
		writeError(w, r, http.StatusBadRequest, "validation", "admin_user: letters, numbers, dot, dash, underscore, @ only")
		return
	}
	if !emailRe.MatchString(body.AdminEmail) {
		writeError(w, r, http.StatusBadRequest, "validation", "A valid admin email is required")
		return
	}
	generated := false
	if body.AdminPassword == "" {
		body.AdminPassword = randomPassword()
		generated = true
	}
	if len(body.AdminPassword) < 12 {
		writeError(w, r, http.StatusBadRequest, "validation", "admin password must be at least 12 characters")
		return
	}
	if a.prov == nil {
		writeError(w, r, http.StatusServiceUnavailable, "demo_mode", "WordPress install needs the real server install (demo mode)")
		return
	}
	if err := a.quotaCheck(site.OwnerID, "databases"); err != nil {
		writeError(w, r, http.StatusForbidden, "quota_exceeded", err.Error())
		return
	}
	// Derive DB identifiers from domain.
	base := strings.NewReplacer(".", "_", "-", "_").Replace(site.Domain)
	if len(base) > 40 {
		base = base[:40]
	}
	dbName, dbUser := "wp_"+base, "wp_"+base+"_u"
	if len(dbUser) > 64 {
		dbUser = dbUser[:64]
	}
	for _, existing := range a.store.Resources("databases") {
		if existing.Fields["name"] == dbName {
			writeError(w, r, http.StatusConflict, "conflict", "Database "+dbName+" already exists — WordPress may already be installed")
			return
		}
	}
	dbPass, err := a.prov.CreateDatabase(r.Context(), dbName, dbUser, "")
	if err != nil {
		a.job(site.OrganizationID, "wordpress.install", site.Domain, "failed", err.Error())
		writeError(w, r, http.StatusBadGateway, "provision_failed", "Database creation failed: "+err.Error())
		return
	}
	out, err := a.prov.InstallWordPress(r.Context(), WPInstallOpts{
		Domain: site.Domain, Title: body.Title, AdminUser: body.AdminUser,
		AdminEmail: body.AdminEmail, AdminPassword: body.AdminPassword,
		DBName: dbName, DBUser: dbUser, DBPassword: dbPass,
	})
	if err != nil {
		a.job(site.OrganizationID, "wordpress.install", site.Domain, "failed", err.Error())
		writeError(w, r, http.StatusBadGateway, "wordpress_failed", err.Error())
		return
	}
	a.store.CreateResource("databases", Resource{OrganizationID: site.OrganizationID, OwnerID: site.OwnerID,
		Fields: map[string]any{"name": dbName, "username": dbUser, "engine": "mariadb",
			"host": "localhost", "status": "active", "website_id": site.ID, "app": "wordpress"}})
	a.store.UpdateWebsite(site.ID, map[string]any{"wordpress": true})
	a.job(site.OrganizationID, "wordpress.install", site.Domain, "succeeded", "WordPress installed")
	resp := map[string]any{"ok": true, "output": out,
		"message": "WordPress installed on " + site.Domain,
		"wordpress": map[string]any{
			"url": "http://" + site.Domain, "admin_url": "http://" + site.Domain + "/wp-admin",
			"admin_user": body.AdminUser, "admin_email": body.AdminEmail,
			"database": dbName, "database_user": dbUser,
		}}
	if generated {
		resp["wordpress"].(map[string]any)["admin_password"] = body.AdminPassword // once
	}
	writeJSON(w, http.StatusCreated, resp)
}

// --- PHP settings / logs / usage ---

func (a *app) handlePHPSettings(w http.ResponseWriter, r *http.Request) {
	site, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	var body struct {
		MemoryMB   int  `json:"memory_mb"`
		UploadMB   int  `json:"upload_mb"`
		MaxExecSec int  `json:"max_execution_seconds"`
		PHPInfo    bool `json:"phpinfo"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	settings := PHPSettings{MemoryMB: body.MemoryMB, UploadMB: body.UploadMB, MaxExecSec: body.MaxExecSec}.normalized()
	if err := validPHPSettings(settings); err != nil {
		writeError(w, r, http.StatusBadRequest, "validation", err.Error())
		return
	}
	if a.prov != nil {
		opts := a.siteOpts(*site, site.Status == "suspended")
		opts.PHP = settings
		if err := a.prov.ApplySite(r.Context(), site.Domain, opts); err != nil {
			writeError(w, r, http.StatusBadGateway, "provision_failed", err.Error())
			return
		}
		if err := a.prov.SetPHPInfo(site.Domain, body.PHPInfo); err != nil {
			writeError(w, r, http.StatusBadGateway, "provision_failed", err.Error())
			return
		}
	}
	updated, _ := a.store.UpdateWebsite(site.ID, map[string]any{
		"php_memory_mb": settings.MemoryMB, "php_upload_mb": settings.UploadMB,
		"php_max_execution_seconds": settings.MaxExecSec, "phpinfo": body.PHPInfo})
	msg := "PHP settings saved and PHP-FPM pool reloaded"
	if body.PHPInfo {
		msg += ". phpinfo is ON at http://" + site.Domain + "/stack-phpinfo.php — turn it off after checking!"
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": updated, "message": msg})
}

func (a *app) handleWebsiteLogs(w http.ResponseWriter, r *http.Request) {
	site, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	kind := r.URL.Query().Get("type")
	if kind == "" {
		kind = "error"
	}
	lines, _ := strconv.Atoi(r.URL.Query().Get("lines"))
	if a.prov == nil {
		writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
			"domain": site.Domain, "type": kind, "lines": "(demo mode — no real log files)"}})
		return
	}
	text, err := a.prov.TailLog(site.Domain, kind, lines)
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "validation", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"domain": site.Domain, "type": kind, "lines": text}})
}

func (a *app) handleWebsiteUsage(w http.ResponseWriter, r *http.Request) {
	site, ok := a.websiteForUser(w, r)
	if !ok {
		return
	}
	diskMB, bwMB, reqs := site.DiskMB, 0.0, 0
	if a.prov != nil {
		diskMB = a.prov.DiskUsageMB(site.Domain)
		bwMB, reqs = a.prov.BandwidthMB(site.Domain)
		a.store.UpdateWebsite(site.ID, map[string]any{"disk_mb": diskMB})
	}
	var plan *Plan
	if owner, ok := a.store.UserByID(site.OwnerID); ok && owner.PlanID != "" {
		plan, _ = a.store.Plan(owner.PlanID)
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"domain": site.Domain, "disk_mb": diskMB, "bandwidth_mb": bwMB,
		"requests": reqs, "plan": plan,
		"note": "Bandwidth is approximated from the nginx access log on this server.",
	}})
}

// --- Panel settings ---

func (a *app) handleGetPanelSettings(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"panel_hostname": a.store.Setting("panel_hostname"),
		"app_name":       appName(), "version": version,
	}})
}

func (a *app) handleSetPanelHostname(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Hostname string `json:"hostname"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	body.Hostname = strings.ToLower(strings.TrimSpace(body.Hostname))
	if !validDomain(body.Hostname) {
		writeError(w, r, http.StatusBadRequest, "validation", "Enter a valid hostname like panel.example.com")
		return
	}
	if a.prov != nil {
		if err := a.prov.SetPanelHostname(r.Context(), body.Hostname); err != nil {
			writeError(w, r, http.StatusBadGateway, "provision_failed", err.Error())
			return
		}
	}
	a.store.SetSetting("panel_hostname", body.Hostname)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true,
		"message": "Panel hostname set to " + body.Hostname + ". Add a DNS A record for it pointing to this server, then issue panel SSL."})
}

func (a *app) handlePanelSSL(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Email string `json:"email"`
	}
	_ = decodeJSON(w, r, &body)
	hostname := a.store.Setting("panel_hostname")
	if hostname == "" {
		writeError(w, r, http.StatusBadRequest, "validation", "Set the panel hostname first (Settings), point its DNS A record here, then issue SSL")
		return
	}
	if body.Email == "" {
		body.Email = userFrom(r.Context()).Email
	}
	if !emailRe.MatchString(body.Email) {
		writeError(w, r, http.StatusBadRequest, "validation", "A valid email is required for Let's Encrypt")
		return
	}
	if a.prov == nil {
		writeError(w, r, http.StatusServiceUnavailable, "demo_mode", "Panel SSL needs the real server install (demo mode)")
		return
	}
	out, err := a.prov.IssuePanelSSL(r.Context(), hostname, body.Email)
	if err != nil {
		writeError(w, r, http.StatusBadGateway, "ssl_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "output": out,
		"message": "Panel SSL issued. Open https://" + hostname})
}
