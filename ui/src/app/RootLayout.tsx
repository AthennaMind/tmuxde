import { useEffect } from "react";
import { Outlet } from "react-router";
import { ThemeProvider } from "@/theme/ThemeProvider";
import { Toaster } from "@/shared/ui/kit";
import { PwaProvider } from "@/features/pwa/PwaProvider";
import { bootUploadedFonts } from "@/features/fonts/fontsBoot";

/**
 * Wraps every route. Base metadata lives in index.html. Workspace titles
 * follow active view inside terminal layout.
 */
export function RootLayout() {
  // After first paint, from its own chunk. Fonts uploaded on this device.
  useEffect(() => bootUploadedFonts(), []);
  return (
    // Dark by default rather than following the OS. This is a terminal, and
    // the dark look is the canonical one. Light mode is one tap away.
    <ThemeProvider defaultTheme="dark">
      <PwaProvider />
      <Outlet />
      <Toaster />
    </ThemeProvider>
  );
}
