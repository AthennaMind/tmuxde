/**
 * Starts uploaded fonts from their own chunk. The app calls this after its
 * first render, so boot loads no font code and waits for no storage. A
 * font a theme names that is uploaded here shows once it is registered.
 */
export function bootUploadedFonts(): void {
  void import("./uploadedFonts").then(
    (fonts) => fonts.startUploadedFonts(),
    () => {},
  );
}
