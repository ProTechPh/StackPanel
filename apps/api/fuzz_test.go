// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"path"
	"strings"
	"testing"
)

// FuzzCleanRel: a client-supplied path must never escape the document root.
func FuzzCleanRel(f *testing.F) {
	for _, seed := range []string{
		"", ".", "/", "a/b", "../../etc/passwd", "/a/../../b", "a//b/",
		`..\..\x`, "a/./b/../c", "..", "./..",
	} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, rel string) {
		out := cleanRel(rel)
		if strings.HasPrefix(out, "/") {
			t.Fatalf("cleanRel(%q) = %q: absolute result", rel, out)
		}
		for _, part := range strings.Split(out, "/") {
			if part == ".." {
				t.Fatalf("cleanRel(%q) = %q: escaping segment", rel, out)
			}
		}
		if joined := path.Join("/docroot", out); joined != "/docroot" && !strings.HasPrefix(joined, "/docroot/") {
			t.Fatalf("cleanRel(%q) = %q: joined path escapes: %q", rel, out, joined)
		}
	})
}

// FuzzValidateZipEntryName: accepted zip entries must stay under the destination.
func FuzzValidateZipEntryName(f *testing.F) {
	for _, seed := range []string{
		"a.txt", "dir/b.txt", "../evil", "/abs", "C:/x", "a/../../b",
		`a\..\b`, "", "a/\x00b", "..", "dir/",
	} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, name string) {
		out, err := validateZipEntryName(name)
		if err != nil {
			return
		}
		if strings.HasPrefix(out, "/") || strings.ContainsRune(name, '\x00') {
			t.Fatalf("accepted unsafe %q -> %q", name, out)
		}
		for _, part := range strings.Split(out, "/") {
			if part == ".." {
				t.Fatalf("accepted escaping %q -> %q", name, out)
			}
		}
		if joined := path.Join("/dest", out); joined != "/dest" && !strings.HasPrefix(joined, "/dest/") {
			t.Fatalf("accepted escaping %q -> %q (join %q)", name, out, joined)
		}
	})
}

// FuzzPublicResource: response fields must never expose secret-looking keys.
func FuzzPublicResource(f *testing.F) {
	f.Add("password", "x")
	f.Add("name", "site")
	f.Add("api_secret_key", "s")
	f.Add("Password", "x")
	f.Fuzz(func(t *testing.T, key, value string) {
		out := publicResource(Resource{ID: "r1", Fields: map[string]any{key: value}})
		for k := range out.Fields {
			low := strings.ToLower(k)
			if strings.Contains(low, "password") || strings.Contains(low, "secret") || strings.Contains(low, "hash") {
				t.Fatalf("publicResource leaked %q for input key %q", k, key)
			}
		}
	})
}
