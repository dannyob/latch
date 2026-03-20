package main

import (
	"os"
	"path/filepath"
	"testing"

	"filippo.io/age"
)

func TestMainRun(t *testing.T) {
	identity, err := age.GenerateX25519Identity()
	if err != nil {
		t.Fatal(err)
	}
	pubFile := filepath.Join(t.TempDir(), "server.pub")
	os.WriteFile(pubFile, []byte(identity.Recipient().String()+"\n"), 0644)

	srcDir := t.TempDir()
	os.WriteFile(filepath.Join(srcDir, "article.html"), []byte("<h1>Hello</h1>"), 0644)

	outDir := t.TempDir()

	err = run([]string{filepath.Join(srcDir, "article.html")}, pubFile, outDir, "latch.example")
	if err != nil {
		t.Fatal(err)
	}

	if _, err := os.Stat(filepath.Join(outDir, "article.html.age")); err != nil {
		t.Fatal("article.html.age not created")
	}
	if _, err := os.Stat(filepath.Join(outDir, "index.html")); err != nil {
		t.Fatal("index.html not created")
	}
}
