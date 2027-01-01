/* tinyasr-transcribe: stdin/stdout harness around libtinyasr's file API.
 *
 * Built by scripts/install-tinyasr.sh against a locally built libtinyasr.a;
 * the binary is not shipped in the npm package.
 *
 *   tinyasr-transcribe transcribe <model.tzf> <silero_vad.onnx> <lang> <threads> [tinypar.tpar]
 *       stdin: f32le mono 16 kHz PCM. stdout: one JSON word array per line.
 *   tinyasr-transcribe detect <tinylid.bin> <silero_vad.onnx> <candidates>
 *       stdin: f32le mono 16 kHz PCM. stdout: detected language code (or empty).
 *   tinyasr-transcribe version
 *       stdout: the library/model-format version.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>

#include "tinyasr.h"
#include "tinylid.h"

static void *slurp(const char *path, size_t *len) {
    FILE *f = fopen(path, "rb");
    if (!f) { perror(path); exit(1); }
    fseek(f, 0, SEEK_END);
    long size = ftell(f);
    if (size < 0) { fclose(f); fprintf(stderr, "cannot size %s\n", path); exit(1); }
    rewind(f);
    void *buf = malloc(size ? (size_t)size : 1);
    if (fread(buf, 1, (size_t)size, f) != (size_t)size) {
        perror(path); fclose(f); exit(1);
    }
    fclose(f);
    *len = (size_t)size;
    return buf;
}

static float *slurp_stdin(size_t *count) {
    size_t cap = 1 << 16, len = 0;
    float *buf = malloc(cap * sizeof(float));
    for (;;) {
        if (len == cap) {
            cap *= 2;
            buf = realloc(buf, cap * sizeof(float));
        }
        size_t n = fread(buf + len, sizeof(float), cap - len, stdin);
        len += n;
        if (n == 0) break;
    }
    *count = len;
    return buf;
}

static int do_transcribe(int argc, char **argv) {
    if (argc < 6) {
        fprintf(stderr, "usage: transcribe <model.tzf> <vad.onnx> <lang> <threads> [tinypar.tpar]\n");
        return 2;
    }
    char err[512];
    tinyasr_models *m = tinyasr_load_file(argv[2], argv[3], err, sizeof err);
    if (!m) { fprintf(stderr, "load: %s\n", err); return 1; }
    tinyasr_set_threads(m, (uint32_t)atoi(argv[5]));
    if (argc > 6) {
        char perr[512] = "";
        if (!tinyasr_set_para_file(m, argv[6], perr, sizeof perr))
            fprintf(stderr, "warning: tinypar not loaded: %s\n", perr);
    }
    size_t n;
    float *pcm = slurp_stdin(&n);
    tinyasr_file *f = tinyasr_file_new(m, argv[4], 0, err, sizeof err);
    if (!f) { fprintf(stderr, "file_new: %s\n", err); return 1; }
    const size_t chunk = 16000;
    const char *js;
    for (size_t off = 0; off < n; off += chunk) {
        size_t take = off + chunk > n ? n - off : chunk;
        tinyasr_file_push(f, pcm + off, take);
        while ((js = tinyasr_file_next(f)) != NULL) puts(js);
    }
    tinyasr_file_finish(f);
    while ((js = tinyasr_file_next(f)) != NULL) puts(js);
    fflush(stdout);
    tinyasr_file_free(f);
    tinyasr_free(m);
    free(pcm);
    return 0;
}

static int do_detect(int argc, char **argv) {
    if (argc < 5) {
        fprintf(stderr, "usage: detect <tinylid.bin> <vad.onnx> <candidates>\n");
        return 2;
    }
    size_t lid_len, vad_len;
    uint8_t *lid_bytes = slurp(argv[2], &lid_len);
    uint8_t *vad_bytes = slurp(argv[3], &vad_len);
    TinylidModel *lid = tinylid_load(lid_bytes, lid_len);
    if (!lid) { fprintf(stderr, "tinylid load failed\n"); return 1; }
    tinylid_set_vad(lid, vad_bytes, vad_len);
    size_t n;
    float *pcm = slurp_stdin(&n);
    char lang[32] = "";
    float p = 0;
    if (tinylid_detect(lid, pcm, n, argv[4], lang, sizeof lang, &p) == 1)
        puts(lang);
    fflush(stdout);
    tinylid_free(lid);
    free(pcm);
    free(lid_bytes);
    free(vad_bytes);
    return 0;
}

int main(int argc, char **argv) {
    if (argc < 2) {
        fprintf(stderr, "usage: tinyasr-transcribe <transcribe|detect|version> ...\n");
        return 2;
    }
    if (strcmp(argv[1], "transcribe") == 0) return do_transcribe(argc, argv);
    if (strcmp(argv[1], "detect") == 0) return do_detect(argc, argv);
    if (strcmp(argv[1], "version") == 0) {
        printf("%u\n", tinyasr_version());
        return 0;
    }
    fprintf(stderr, "unknown mode: %s\n", argv[1]);
    return 2;
}
