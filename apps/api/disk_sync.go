// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"context"
	"math"
	"os"
	"strconv"
	"strings"
	"time"
)

// Background Disk & Database Size Sync:
//   - Periodically refreshes Website.DiskMB (via prov.DiskUsageMB) and
//     Database size_mb (MariaDB + PostgreSQL) so the Websites list, Dashboard
//     storage charts, and plan diskQuotaCheck() always reflect real disk usage.

func (a *app) syncDiskUsageOnce(ctx context.Context) {
	if a.prov == nil {
		return
	}
	// 1. Refresh Website disk_mb
	for _, site := range a.store.Websites() {
		if site.Domain == "" || site.Kind == "redirect" {
			continue
		}
		mb := a.prov.DiskUsageMB(site.Domain)
		if mb != site.DiskMB {
			_, _ = a.store.UpdateWebsite(site.ID, map[string]any{"disk_mb": mb})
		}
	}

	// 2. Refresh MariaDB database size_mb in one fast query
	mariaSizes := map[string]int64{}
	mysqlBin := a.prov.cfg.MysqlBin
	if _, err := os.Stat("/usr/bin/mariadb"); err == nil {
		mysqlBin = "/usr/bin/mariadb"
	} else if mysqlBin == "" {
		mysqlBin = "mysql"
	}
	if raw, err := a.prov.run(ctx, "", mysqlBin, "-NBe",
		`SELECT TABLE_SCHEMA, COALESCE(CEIL(SUM(DATA_LENGTH + INDEX_LENGTH)/1024/1024), 0) FROM information_schema.TABLES GROUP BY TABLE_SCHEMA;`); err == nil {
		for _, line := range strings.Split(raw, "\n") {
			parts := strings.Split(strings.TrimSpace(line), "\t")
			if len(parts) == 2 && reAdoptDBName.MatchString(parts[0]) {
				if f, err := strconv.ParseFloat(parts[1], 64); err == nil {
					mariaSizes[strings.ToLower(parts[0])] = int64(math.Ceil(f))
				}
			}
		}
	}

	// 3. Refresh PostgreSQL database size_mb in one fast query
	pgSizes := map[string]int64{}
	if pgAvailable() {
		if raw, err := runPostgresSQL(ctx, "postgres",
			`SELECT datname, CEIL(pg_database_size(datname)::numeric / 1048576) FROM pg_database WHERE NOT datistemplate;`); err == nil {
			for _, line := range strings.Split(raw, "\n") {
				parts := strings.Split(strings.TrimSpace(line), "|")
				if len(parts) == 2 && reAdoptDBName.MatchString(parts[0]) {
					if f, err := strconv.ParseFloat(parts[1], 64); err == nil {
						pgSizes[strings.ToLower(parts[0])] = int64(math.Ceil(f))
					}
				}
			}
		}
	}

	for _, dbRes := range a.store.Resources("databases") {
		name := strings.ToLower(strings.TrimSpace(fieldStr(dbRes, "name")))
		if name == "" {
			continue
		}
		var newMB int64
		var found bool
		if isPostgresEngine(fieldStr(dbRes, "engine")) {
			newMB, found = pgSizes[name]
		} else {
			newMB, found = mariaSizes[name]
		}
		if found && newMB != fieldInt(dbRes, "size_mb") {
			_, _ = a.store.UpdateResource("databases", dbRes.ID, map[string]any{"size_mb": newMB})
		}
	}
}

func (a *app) startDiskUsageSync(ctx context.Context) {
	go func() {
		select {
		case <-ctx.Done():
			return
		case <-time.After(5 * time.Second):
		}
		a.syncDiskUsageOnce(ctx)
		ticker := time.NewTicker(10 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				a.syncDiskUsageOnce(ctx)
			}
		}
	}()
}
