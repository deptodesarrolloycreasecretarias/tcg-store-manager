/**
 * Guarda un Blob como archivo.
 *
 * Usa un `<a download>` con object URL. Funciona en navegadores y en el WebView2 de Windows.
 * En WebKitGTK (Tauri en Linux) la descarga puede ignorarse; si hace falta, este es el único
 * punto a cambiar por un diálogo nativo (`@tauri-apps/plugin-dialog` + `plugin-fs`).
 */
export async function saveBlob(blob: Blob, fileName: string): Promise<void> {
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.rel = "noopener";
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    // Dar tiempo a que el navegador inicie la descarga antes de liberar la URL.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}
