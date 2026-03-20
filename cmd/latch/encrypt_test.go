package main

import (
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"filippo.io/age"
)

func TestEncryptFile(t *testing.T) {
	identity, err := age.GenerateX25519Identity()
	if err != nil {
		t.Fatal(err)
	}

	outDir := t.TempDir()
	err = encryptFile("testdata/sample.html", outDir, []age.Recipient{identity.Recipient()})
	if err != nil {
		t.Fatal(err)
	}

	encPath := filepath.Join(outDir, "sample.html.age")
	if _, err := os.Stat(encPath); os.IsNotExist(err) {
		t.Fatalf("encrypted file not created: %s", encPath)
	}

	f, err := os.Open(encPath)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()

	r, err := age.Decrypt(f, identity)
	if err != nil {
		t.Fatalf("decrypt failed: %v", err)
	}
	decrypted, err := io.ReadAll(r)
	if err != nil {
		t.Fatalf("read decrypted: %v", err)
	}

	if !strings.Contains(string(decrypted), "<h1>Test</h1>") {
		t.Fatalf("decrypted content wrong: %s", string(decrypted))
	}
}

func TestEncryptFilePreservesSubdirectory(t *testing.T) {
	identity, err := age.GenerateX25519Identity()
	if err != nil {
		t.Fatal(err)
	}

	srcDir := t.TempDir()
	os.MkdirAll(filepath.Join(srcDir, "images"), 0755)
	os.WriteFile(filepath.Join(srcDir, "images", "test.png"), []byte("fakepng"), 0644)

	outDir := t.TempDir()
	err = encryptFile(filepath.Join(srcDir, "images", "test.png"), outDir, []age.Recipient{identity.Recipient()})
	if err != nil {
		t.Fatal(err)
	}

	encPath := filepath.Join(outDir, "test.png.age")
	if _, err := os.Stat(encPath); os.IsNotExist(err) {
		t.Fatalf("encrypted file not created: %s", encPath)
	}
}
