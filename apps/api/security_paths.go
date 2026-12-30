// SPDX-License-Identifier: AGPL-3.0-only
package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// safeJoinUnder joins elems under base and guarantees the resulting cleaned
// path is strictly inside base (or equal to base when elems are empty),
// rejecting any ".." traversal or absolute element escape.
func safeJoinUnder(base string, elems ...string) (string, error) {
	cleanBase := filepath.Clean(base)
	parts := make([]string, 0, len(elems)+1)
	parts = append(parts, cleanBase)
	for _, e := range elems {
		if strings.ContainsRune(e, '\x00') {
			return "", fmt.Errorf("invalid null byte in path")
		}
		parts = append(parts, e)
	}
	target := filepath.Clean(filepath.Join(parts...))
	rel, err := filepath.Rel(cleanBase, target)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) || filepath.IsAbs(rel) {
		return "", fmt.Errorf("path escapes base directory")
	}
	return target, nil
}

// safeSingleSegment ensures s is a single clean filename/directory segment
// with no path separators or ".." traversal.
func safeSingleSegment(s string) (string, error) {
	s = strings.TrimSpace(s)
	if s == "" || s == "." || s == ".." || strings.ContainsAny(s, "/\\\x00") || filepath.Base(s) != s {
		return "", fmt.Errorf("invalid path segment")
	}
	return s, nil
}
