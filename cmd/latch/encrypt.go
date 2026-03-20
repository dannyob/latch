package main

import (
	"io"
	"os"
	"path/filepath"

	"filippo.io/age"
)

func encryptDir(srcDir string, outDir string, recipients []age.Recipient) error {
	return filepath.Walk(srcDir, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		if info.IsDir() {
			rel, _ := filepath.Rel(srcDir, path)
			return os.MkdirAll(filepath.Join(outDir, rel), 0755)
		}

		rel, _ := filepath.Rel(srcDir, path)
		outSubDir := filepath.Join(outDir, filepath.Dir(rel))
		return encryptFile(path, outSubDir, recipients)
	})
}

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
