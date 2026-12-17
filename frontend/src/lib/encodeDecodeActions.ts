import {
  base64ToBinaryFile,
  binaryFileToBase64,
  inspectBase64Payload,
  isTauriRuntime,
  pickLocalFile,
  pickSavePath,
} from "./ipc";

function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} 字节`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * EmEditor-style one-step `Binary File -> Base64`:
 * Immediately opens the native file picker, encodes the selected binary file to Base64,
 * and returns the Base64 string so the caller inserts it right at the cursor!
 * If the file exceeds 16 MB, automatically offers saving directly to a `.b64.txt` file.
 */
export async function pickBinaryFileAsBase64(options?: {
  lineWrap?: number;
  includeDataUri?: boolean;
}): Promise<{
  cancelled?: boolean;
  base64?: string;
  savedToPath?: string;
  summary: string;
}> {
  const lineWrap = options?.lineWrap ?? 0;
  const includeDataUri = options?.includeDataUri ?? false;

  if (!isTauriRuntime()) {
    // Browser preview fallback using a transient file input
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.onchange = () => {
        const file = input.files?.[0];
        if (!file) {
          resolve({ cancelled: true, summary: "" });
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          const bytes = new Uint8Array(reader.result as ArrayBuffer);
          let bin = "";
          for (let i = 0; i < bytes.length; i++) {
            bin += String.fromCharCode(bytes[i]);
          }
          let b64 = btoa(bin);
          if (lineWrap > 0) {
            b64 = b64.replace(new RegExp(`.{1,${lineWrap}}`, "g"), "$&\n").trimEnd();
          }
          if (includeDataUri) {
            b64 = `data:${file.type || "application/octet-stream"};base64,${b64}`;
          }
          resolve({
            base64: b64,
            summary: `已将 ${file.name}（${formatBytesCompact(bytes.length)}）编码并插入到光标处`,
          });
        };
        reader.readAsArrayBuffer(file);
      };
      input.click();
    });
  }

  const picked = await pickLocalFile({
    title: "选择二进制文件转为 Base64（直接插入文档）",
  });
  if (!picked || picked.length === 0) {
    return { cancelled: true, summary: "" };
  }
  const inputPath = picked[0];

  try {
    const res = await binaryFileToBase64({
      inputPath,
      lineWrap,
      includeDataUri,
    });
    return {
      base64: res.base64_text ?? "",
      summary: `已转换并插入 Base64（原文件 ${formatBytesCompact(res.byte_size)}，${res.base64_len.toLocaleString()} 字符）`,
    };
  } catch (err) {
    const msg = String(err);
    // For huge >16MB files, offer direct streaming export to a .b64.txt file
    if (msg.includes("16 MB")) {
      const outPath = await pickSavePath({
        title: "文件大于 16 MB，请选择 Base64 文本文件保存路径",
        defaultPath: `${inputPath}.b64.txt`,
      });
      if (!outPath) return { cancelled: true, summary: "" };
      const res = await binaryFileToBase64({
        inputPath,
        outputPath: outPath,
        lineWrap,
        includeDataUri,
      });
      return {
        savedToPath: res.output_path ?? outPath,
        summary: `超大二进制文件已直接导出为 Base64 文件：${res.output_path}（${formatBytesCompact(res.byte_size)}）`,
      };
    }
    throw err;
  }
}

/**
 * EmEditor-style one-step `Base64 -> Binary File`:
 * Decodes the selected Base64 text (or whole document), detects its real file extension
 * via magic bytes, immediately opens the native Save dialog, and writes the raw binary!
 */
export async function dumpBase64TextToBinaryFile(
  rawBase64: string
): Promise<{
  cancelled?: boolean;
  outputPath?: string;
  summary: string;
}> {
  if (!rawBase64.trim()) {
    throw new Error("当前选中内容或文档为空，没有可解码的 Base64 文本");
  }

  // Validate & auto-detect real file extension from leading magic bytes
  const inspected = await inspectBase64Payload(rawBase64);
  const suggestedName = `decoded.${inspected.suggested_ext || "bin"}`;

  if (!isTauriRuntime()) {
    const trimmed = rawBase64.trim();
    const body = /^data:[^;]+;base64,/i.test(trimmed)
      ? trimmed.slice(trimmed.indexOf(";base64,") + 8)
      : trimmed;
    let clean = body.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
    if (clean.length % 4 === 2) clean += "==";
    else if (clean.length % 4 === 3) clean += "=";
    const rawBin = atob(clean);
    const bytes = new Uint8Array(rawBin.length);
    for (let i = 0; i < rawBin.length; i++) bytes[i] = rawBin.charCodeAt(i);
    const blob = new Blob([bytes], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = suggestedName;
    a.click();
    URL.revokeObjectURL(url);
    return {
      outputPath: suggestedName,
      summary: `已转储二进制文件 ${suggestedName}（${formatBytesCompact(bytes.length)}）`,
    };
  }

  const outPath = await pickSavePath({
    title: "将 Base64 转储为二进制文件",
    defaultPath: suggestedName,
  });
  if (!outPath) {
    return { cancelled: true, summary: "" };
  }

  const res = await base64ToBinaryFile({
    base64Text: rawBase64,
    outputPath: outPath,
  });
  return {
    outputPath: res.output_path,
    summary: `已转储二进制文件：${res.output_path}（${formatBytesCompact(res.byte_size)}）`,
  };
}
