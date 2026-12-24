// SPDX-License-Identifier: AGPL-3.0-only
package main

import "testing"

func TestDetectProviderFromNS(t *testing.T) {
	id, name, _, _, auto := detectProviderFromNS([]string{"aria.ns.cloudflare.com.", "brett.ns.cloudflare.com."})
	if id != "cloudflare" || name != "Cloudflare" || !auto {
		t.Fatalf("expected cloudflare auto=true, got %q %q %v", id, name, auto)
	}
	id, name, _, _, auto = detectProviderFromNS([]string{"ns41.domaincontrol.com"})
	if id != "godaddy" || name != "GoDaddy" || auto {
		t.Fatalf("expected godaddy, got %q %q %v", id, name, auto)
	}
	id, _, _, _, _ = detectProviderFromNS([]string{"dns1.registrar-servers.com"})
	if id != "namecheap" {
		t.Fatalf("expected namecheap, got %q", id)
	}
	cands := candidateParentDomains("shop.eu.client.com")
	if len(cands) != 3 || cands[0] != "shop.eu.client.com" || cands[2] != "client.com" {
		t.Fatalf("unexpected parent candidates: %v", cands)
	}
}
