export const SYNTHETIC_WOFF2 = new Uint8Array(
  Buffer.from(
    'd09GMgABAAAAAAG4AAoAAAAABBgAAAFwAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAABmAAgQAKcFoLGAABNgIkAxQEIAWCUgcgGzkDyI7UVveLlYgHau7zbXYPUeeuxJlKREUEsuqryrJQv1UI41lYQEmQxCEthcidJm1pgK0dSaSJtkQeJJIsyyjxALM4STDQ9GQ7sxczXRAeJRNSdiqcVUNWyZZjfg3DWoXfJCHgBrMXrJjlsallGfMScaHf6gUIX7P7yAUkRAxEwgJRwEBRIxZIhqJWEmSmVZUlpmJb+XhxFADNYDwgYiqmIVBFFaLwna8kgRoBjUhoRzcgAYKZlKSppg1ual1HbVMp7g++L1T9MQcmzZmkyM/kQEDg8PMvr2ub8K2+KX4AAKB8Fm/GHPUyAYGvygcQxwoAgJrwlayiyHYr4jlD4weFgBpJAAEAAE0qopAaBN0MmVbdJAP1U6vfLNp12+47tDptOwVdIVPrHEmvK7Rrdf3XHWo9NdtuJ2y1T26xLQ45bKEttjlitw0OyracGYFRlRdPXHOn+vqL/OWCp726fbv+6ptbX3ZXzgQRday8pAA=',
    'base64',
  ),
);

export const ALL_CODEPOINTS: readonly number[] = [0x0041, 0x0042, 0xac00, 0x1f600];

export function hasWoff2Magic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x77 &&
    bytes[1] === 0x4f &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x32
  );
}
