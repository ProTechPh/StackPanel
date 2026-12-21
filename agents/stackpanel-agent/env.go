// SPDX-License-Identifier: AGPL-3.0-only
package main

// Environment lookup with StackPanel rename compatibility (rc2).
//
// Primary names are STACK_* / STACKPANEL_*. The pre-rename VELO_* /
// VELOPANEL_* names are still honoured as a fallback so an rc1 env
// file, systemd unit or shell export keeps working after upgrade.
// The new name always wins when both are set. All panel code must
// read configuration through getenv/envOr/envBool/envIntOr — never
// os.Getenv directly — so this fallback cannot be bypassed.

import (
	"os"
	"strings"
)

// legacyEnvKey maps a primary STACK_*/STACKPANEL_* name to its pre-rename
// equivalent, or "" when the key has no legacy form.
func legacyEnvKey(key string) string {
	switch {
	case strings.HasPrefix(key, "STACKPANEL_"):
		return "VELOPANEL_" + strings.TrimPrefix(key, "STACKPANEL_")
	case strings.HasPrefix(key, "STACK_"):
		return "VELO_" + strings.TrimPrefix(key, "STACK_")
	}
	return ""
}

// getenv returns the primary env value, falling back to the legacy
// VELO_*/VELOPANEL_* name when the primary is unset or empty.
func getenv(key string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	if legacy := legacyEnvKey(key); legacy != "" {
		return os.Getenv(legacy)
	}
	return ""
}
