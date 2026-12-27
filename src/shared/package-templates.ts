/** Package archive helpers matching the Fx CLI templates. Pure JS, works in Web and Node. */
import JSZip from 'jszip';

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function encodeBase64(bytes: Uint8Array): string {
  let output = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    output += BASE64_ALPHABET[first >> 2] ?? '';
    output += BASE64_ALPHABET[((first & 0x03) << 4) | ((second ?? 0) >> 4)] ?? '';
    if (second === undefined) {
      output += '==';
      break;
    }
    output += BASE64_ALPHABET[((second & 0x0f) << 2) | ((third ?? 0) >> 6)] ?? '';
    if (third === undefined) {
      output += '=';
      break;
    }
    output += BASE64_ALPHABET[third & 0x3f] ?? '';
  }
  return output;
}

export function packageReadme(name: string): string {
  return `Packaged with Triflare Fx.\nLoad ${name}.pmp in the PenguinMod editor.\n`;
}

export function packageHtml(archive: Uint8Array, name: string): string {
  const base64 = encodeBase64(archive);
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${name}</title></head>
<body>
<h1>${name}</h1>
<p>Download the project and open it in the PenguinMod editor.</p>
<p><a download="${name}.pmp" href="data:application/octet-stream;base64,${base64}">Download ${name}.pmp</a></p>
</body>
</html>
`;
}

export async function packageZipBytes(archive: Uint8Array, name: string): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(`${name}.pmp`, archive);
  zip.file('README.txt', packageReadme(name));
  return zip.generateAsync({ type: 'uint8array' });
}

export async function zipEntries(archive: Uint8Array, name: string): Promise<string[]> {
  const zip = await JSZip.loadAsync(await packageZipBytes(archive, name));
  return Object.keys(zip.files).sort();
}

export async function zipEntryText(archive: Uint8Array, name: string): Promise<string | null> {
  const zip = await JSZip.loadAsync(await packageZipBytes(archive, name));
  const file = zip.file('README.txt');
  return file ? file.async('string') : null;
}
