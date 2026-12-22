//go:build integration

// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"os"
	"path/filepath"
	"testing"
)

// TestPGStoreRoundTrip exercises the PostgreSQL state store against a
// real server (DATABASE_URL). It is excluded from the normal test run by
// the integration build tag:
//
//	DATABASE_URL=postgres://user:pass@127.0.0.1:5432/db?sslmode=disable \
//	  go test -tags=integration -run TestPG ./...
func TestPGStoreRoundTrip(t *testing.T) {
	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		t.Skip("DATABASE_URL not set; skipping PostgreSQL integration test")
	}
	t.Setenv("STACKPANEL_ADMIN_PASSWORD", "integration-test-password-123")
	jsonPath := filepath.Join(t.TempDir(), "state.json")

	s, demo, err := openPGStore(dsn, jsonPath)
	if err != nil {
		t.Fatalf("openPGStore: %v", err)
	}
	if demo {
		t.Fatal("expected a non-demo store")
	}

	created := s.CreateResource("integration_items", Resource{
		OrganizationID: "org_main", Fields: map[string]any{"name": "first"},
	})
	if _, ok := s.UpdateResource("integration_items", created.ID, map[string]any{"name": "second"}); !ok {
		t.Fatal("UpdateResource: resource not found")
	}

	// A fresh open must reload the persisted state from PostgreSQL.
	s2, _, err := openPGStore(dsn, jsonPath)
	if err != nil {
		t.Fatalf("re-open: %v", err)
	}
	got, ok := s2.Resource("integration_items", created.ID)
	if !ok {
		t.Fatal("resource was not persisted")
	}
	if got.Fields["name"] != "second" {
		t.Fatalf("resource field = %v, want second", got.Fields["name"])
	}

	if !s2.DeleteResource("integration_items", created.ID) {
		t.Fatal("DeleteResource failed")
	}
}
