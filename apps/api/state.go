// SPDX-License-Identifier: AGPL-3.0-only
package main

// Persistent JSON state store (v0.2.0 single-server release).
// Atomic writes (tmp+rename, 0600) after every mutation; a lock file guards
// against two API processes sharing one state file. PostgreSQL remains the
// roadmap store for multi-server (schema in database/migrations).

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

type storedUser struct {
	User
	PasswordHash       string   `json:"password_hash"`
	Salt               string   `json:"salt"`
	TOTPSecret         string   `json:"totp_secret,omitempty"`
	TOTPEnabled        bool     `json:"totp_enabled,omitempty"`
	RecoveryCodeHashes []string `json:"recovery_code_hashes,omitempty"`
}

type storedServer struct {
	Server
	EnrollmentTokenHash string `json:"enrollment_token_hash,omitempty"`
}

type stateFile struct {
	Version   int                   `json:"version"`
	Users     []storedUser          `json:"users"`
	Orgs      []Organization        `json:"organizations"`
	Servers   []storedServer        `json:"servers"`
	Websites  []Website             `json:"websites"`
	Jobs      []Job                 `json:"jobs"`
	Resources map[string][]Resource `json:"resources"`
	Plans     []Plan                `json:"plans,omitempty"`
	Settings  map[string]string     `json:"settings,omitempty"`
}

func (s *memoryStore) snapshot() stateFile {
	s.mu.RLock()
	defer s.mu.RUnlock()
	// Deep copy: callers marshal the result outside the lock, so no
	// map or slice may stay aliased to the live store (data races).
	st := stateFile{Version: 5}
	st.Plans = append([]Plan{}, s.plans...)
	st.Orgs = append([]Organization{}, s.orgs...)
	st.Jobs = append([]Job{}, s.jobs...)
	st.Settings = make(map[string]string, len(s.settings))
	for k, v := range s.settings {
		st.Settings[k] = v
	}
	for _, w := range s.websites {
		w.Aliases = append([]string{}, w.Aliases...)
		st.Websites = append(st.Websites, w)
	}
	st.Resources = make(map[string][]Resource, len(s.resources))
	for c, list := range s.resources {
		cp := make([]Resource, len(list))
		for i, r := range list {
			cp[i] = r
			if r.Fields != nil {
				f := make(map[string]any, len(r.Fields))
				for k, v := range r.Fields {
					f[k] = v
				}
				cp[i].Fields = f
			}
		}
		st.Resources[c] = cp
	}
	for _, srv := range s.servers {
		st.Servers = append(st.Servers, storedServer{Server: srv, EnrollmentTokenHash: srv.EnrollmentTokenHash})
	}
	for _, u := range s.users {
		st.Users = append(st.Users, storedUser{User: *u, PasswordHash: u.PasswordHash, Salt: u.Salt, TOTPSecret: u.TOTPSecret, TOTPEnabled: u.TOTPEnabled, RecoveryCodeHashes: append([]string{}, u.RecoveryCodeHashes...)})
	}
	if st.Resources == nil {
		st.Resources = map[string][]Resource{}
	}
	return st
}

func storeFromState(st stateFile) *memoryStore {
	s := &memoryStore{orgs: st.Orgs, websites: st.Websites,
		jobs: st.Jobs, resources: st.Resources, plans: st.Plans, settings: st.Settings}
	for _, ss := range st.Servers {
		srv := ss.Server
		srv.EnrollmentTokenHash = ss.EnrollmentTokenHash
		if srv.Kind == "" {
			if srv.ID == "srv_local" {
				srv.Kind = "local"
			} else {
				srv.Kind = "remote"
			}
		}
		s.servers = append(s.servers, srv)
	}
	// v0.2..v0.4 -> v0.5 migration (additive; old state loads unchanged) (additive; old state loads unchanged): defaults for new fields, seed default plans.
	if s.settings == nil {
		s.settings = map[string]string{}
	}
	if s.settings["reseller_plans_cleaned"] == "1" {
		s.settings["reseller_plans_seeded"] = ""
		delete(s.settings, "reseller_plans_cleaned")
	}
	if len(s.plans) == 0 {
		s.plans = defaultPlans(firstOrgID(st.Orgs))
		s.settings["reseller_plans_seeded"] = "1"
	} else if s.settings["reseller_plans_seeded"] != "1" {
		org := firstOrgID(st.Orgs)
		defaults := defaultPlans(org)
		byID := map[string]int{}
		for i, p := range s.plans {
			byID[p.ID] = i
		}
		for _, dp := range defaults {
			if idx, ok := byID[dp.ID]; ok {
				// Backfill newly introduced balanced quotas on legacy default plans.
				if s.plans[idx].MaxApps == 0 && dp.MaxApps > 0 {
					s.plans[idx].MaxApps = dp.MaxApps
				}
				if s.plans[idx].MaxRequests30d == 0 && dp.MaxRequests30d > 0 {
					s.plans[idx].MaxRequests30d = dp.MaxRequests30d
				}
				if s.plans[idx].MaxBackups == 0 && dp.MaxBackups > 0 {
					s.plans[idx].MaxBackups = dp.MaxBackups
				}
				if s.plans[idx].MaxCustomers == 0 && dp.MaxCustomers > 0 {
					s.plans[idx].MaxCustomers = dp.MaxCustomers
				}
			} else if strings.HasPrefix(dp.ID, "plan_reseller_") {
				s.plans = append(s.plans, dp)
			}
		}
		s.settings["reseller_plans_seeded"] = "1"
	}
	// Ensure existing plans get default max_customers & finite auto_backup_limit if zero.
	autoBackupDefaults := map[string]int{
		"plan_starter": 2, "plan_growth": 5, "plan_business": 10,
		"plan_reseller_starter": 7, "plan_reseller_pro": 15, "plan_unlimited": 14,
	}
	for i := range s.plans {
		if s.plans[i].ID == "plan_reseller_starter" && s.plans[i].MaxCustomers == 0 {
			s.plans[i].MaxCustomers = 10
		}
		if s.plans[i].ID == "plan_reseller_pro" && s.plans[i].MaxCustomers == 0 {
			s.plans[i].MaxCustomers = 50
		}
		if def, ok := autoBackupDefaults[s.plans[i].ID]; ok && s.plans[i].AutoBackupLimit == 0 {
			s.plans[i].AutoBackupLimit = def
		}
	}
	if s.resources == nil {
		s.resources = map[string][]Resource{}
	}
	for i := range st.Users {
		u := st.Users[i].User
		u.PasswordHash, u.Salt = st.Users[i].PasswordHash, st.Users[i].Salt
		u.TOTPSecret, u.TOTPEnabled, u.RecoveryCodeHashes = st.Users[i].TOTPSecret, st.Users[i].TOTPEnabled, st.Users[i].RecoveryCodeHashes
		s.users = append(s.users, &u)
	}
	return s
}

// openStore loads state from path, or bootstraps a fresh install:
// demo seed when STACKPANEL_DEMO=1, otherwise one organization + admin from
// STACKPANEL_ADMIN_EMAIL / STACKPANEL_ADMIN_PASSWORD + the local server record.
func openStore(path string) (*memoryStore, bool, error) {
	demo := getenv("STACKPANEL_DEMO") == "1"
	if path == "" {
		if demo {
			return seedStore(), true, nil
		}
		path = "/var/lib/stackpanel/state.json"
	}
	if data, err := os.ReadFile(path); err == nil {
		var st stateFile
		if err := json.Unmarshal(data, &st); err != nil {
			return nil, false, fmt.Errorf("state file %s is corrupt: %w", path, err)
		}
		s := storeFromState(st)
		if err := attachPersistence(s, path); err != nil {
			return nil, false, err
		}
		return s, demo, nil
	} else if !os.IsNotExist(err) {
		return nil, false, err
	}

	var s *memoryStore
	if demo {
		s = seedStore()
	} else {
		s = bootstrapStore()
	}
	if err := attachPersistence(s, path); err != nil {
		return nil, false, err
	}
	if err := s.persist(); err != nil {
		return nil, false, err
	}
	return s, demo, nil
}

func bootstrapStore() *memoryStore {
	now := time.Now().UTC()
	email := strings.ToLower(envOr("STACKPANEL_ADMIN_EMAIL", "admin@stackpanel.local"))
	password := getenv("STACKPANEL_ADMIN_PASSWORD")
	if password == "" {
		password = randomPassword()
		fmt.Fprintf(os.Stderr, "\n*** StackPanel first install: admin %s password %s (set STACKPANEL_ADMIN_PASSWORD to choose your own) ***\n\n", email, password)
	}
	hash, salt := hashPassword(password)
	m := collectMetrics()
	hostname := m.Hostname
	if hostname == "" {
		hostname = "localhost"
	}
	s := &memoryStore{resources: map[string][]Resource{}}
	s.orgs = []Organization{{ID: "org_main", Name: "My Hosting", Slug: "my-hosting",
		Plan: "community", Status: "active", CreatedAt: now, UpdatedAt: now}}
	s.users = []*User{{ID: "usr_admin", OrganizationID: "org_main", Email: email, Status: "active",
		MustChangePassword: getenv("STACKPANEL_ADMIN_PASSWORD") == "",
		Name:               "Administrator", Role: RoleSuperAdmin, PasswordHash: hash, Salt: salt,
		CreatedAt: now, UpdatedAt: now}}
	s.plans = defaultPlans("org_main")
	s.settings = map[string]string{}
	s.servers = []Server{{ID: "srv_local", OrganizationID: "org_main", Name: hostname,
		Hostname: hostname, IP: m.IP, OS: m.OS, Region: "This server",
		Status: "online", AgentVersion: version, Kind: "local", Enrolled: true, LastSeenAt: now, CreatedAt: now, UpdatedAt: now}}
	return s
}

func attachPersistence(s *memoryStore, path string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		return err
	}
	// Advisory lock: fail loudly if another API process owns this state.
	lockPath := path + ".lock"
	lf, err := os.OpenFile(lockPath, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return err
	}
	if err := syscall.Flock(int(lf.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		lf.Close()
		return fmt.Errorf("state file %s is locked by another stackpanel-api process", path)
	}
	// rc2: state holds password hashes/TOTP secrets — force 0600
	// even if a previous install or manual copy loosened it.
	_ = os.Chmod(path, 0o600)
	s.statePath = path
	s.lockFile = lf
	s.onMutate = func() {
		if err := s.persist(); err != nil {
			fmt.Fprintf(os.Stderr, "stackpanel: persist state failed: %v\n", err)
		}
	}
	return nil
}

func (s *memoryStore) persist() error {
	if s.statePath == "" {
		return nil
	}
	data, err := json.MarshalIndent(s.snapshot(), "", "  ")
	if err != nil {
		return err
	}
	tmp := s.statePath + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.statePath)
}

func firstOrgID(orgs []Organization) string {
	if len(orgs) > 0 {
		return orgs[0].ID
	}
	return "org_main"
}
func defaultPlans(org string) []Plan {
	now := time.Now().UTC()
	mk := func(id, name string, disk, bw, req30d int64, web, apps, db, mail, backups, autoBackups, customers int) Plan {
		return Plan{ID: id, OrganizationID: org, Name: name, DiskMB: disk, BandwidthMB: bw,
			MaxRequests30d: req30d, MaxWebsites: web, MaxApps: apps, MaxDatabases: db, MaxEmail: mail,
			MaxBackups: backups, AutoBackupLimit: autoBackups, MaxCustomers: customers, CreatedAt: now, UpdatedAt: now}
	}
	return []Plan{
		mk("plan_starter", "Starter", 5120, 51200, 100000, 1, 2, 2, 5, 5, 2, 0),
		mk("plan_growth", "Growth", 25600, 256000, 1000000, 10, 10, 20, 50, 25, 5, 0),
		mk("plan_business", "Business", 102400, 1024000, 5000000, 50, 25, 100, 250, 100, 10, 0),
		mk("plan_reseller_starter", "Reseller Starter", 51200, 512000, 2000000, 25, 15, 50, 100, 50, 7, 10),
		mk("plan_reseller_pro", "Reseller Pro", 204800, 2048000, 10000000, 100, 50, 200, 500, 200, 15, 50),
		mk("plan_unlimited", "Unlimited", 0, 0, 0, 0, 0, 0, 0, 0, 14, 0),
	}
}
