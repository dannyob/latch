package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestGenerateIndex(t *testing.T) {
	outDir := t.TempDir()
	domain := "latch.example"

	err := generateIndex(outDir, domain)
	if err != nil {
		t.Fatal(err)
	}

	content, err := os.ReadFile(filepath.Join(outDir, "index.html"))
	if err != nil {
		t.Fatal(err)
	}

	html := string(content)
	if !strings.Contains(html, "latch.example") {
		t.Fatal("index.html should reference the domain")
	}
	if !strings.Contains(html, "encrypted") {
		t.Fatal("index.html should mention encryption")
	}
}
