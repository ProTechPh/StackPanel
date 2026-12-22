// SPDX-License-Identifier: AGPL-3.0-only
package main

import "testing"

// rc2 rename: STACK_* primary, VELO_* fallback; legacy unit names map
// to the stackpanel-* units; version is 1.2.9.
func TestRC2AgentEnvFallbackAndVersion(t *testing.T) {
	t.Setenv("VELO_PANEL_URL", "https://old.example.com")
	t.Setenv("STACK_PANEL_URL", "")
	if got := getenv("STACK_PANEL_URL"); got != "https://old.example.com" {
		t.Fatalf("legacy fallback: %q", got)
	}
	t.Setenv("STACK_PANEL_URL", "https://new.example.com")
	if got := getenv("STACK_PANEL_URL"); got != "https://new.example.com" {
		t.Fatalf("primary must win: %q", got)
	}
	if version != "1.2.9" {
		t.Fatalf("version = %q", version)
	}
	if legacyServiceUnit("velopanel-api") != "stackpanel-api" ||
		legacyServiceUnit("velopanel-agent") != "stackpanel-agent" ||
		legacyServiceUnit("nginx") != "nginx" {
		t.Fatal("legacy unit mapping wrong")
	}
	if r := Execute("service.status", map[string]string{"service": "velopanel-api"}); r.Status != "succeeded" {
		t.Fatalf("legacy service name should be accepted+mapped, got %s", r.Status)
	}
}
