package main

import (
	"io"
	"os"
	"path/filepath"

	"filippo.io/age"
)

func encryptFile(srcPath string, outDir string, recipients []age.Recipient) error {
	src, err := os.Open(srcPath)
	if err != nil {
		return err
	}
	defer src.Close()

	outName := filepath.Base(srcPath) + ".age"
	outPath := filepath.Join(outDir, outName)

	dst, err := os.Create(outPath)
	if err != nil {
		return err
	}
	defer dst.Close()

	w, err := age.Encrypt(dst, recipients...)
	if err != nil {
		return err
	}

	if _, err := io.Copy(w, src); err != nil {
		return err
	}

	return w.Close()
}
