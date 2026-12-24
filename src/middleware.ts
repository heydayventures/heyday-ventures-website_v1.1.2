import NextAuth from "next-auth";
import { NextResponse } from "next/server";
import { authConfig } from "@/lib/auth.config";
import { isKnownProductPath } from "@/lib/product-routes";

const { auth } = NextAuth(authConfig);

/** No route answers this path, so a rewrite here renders app/not-found.tsx with status 404. */
const NOT_FOUND_PATH = "/_not-found-product";

/** A path ending in a file extension (e.g. /products/heyday-hs-dl.webp). */
const STATIC_FILE = /\.[a-z0-9]{2,5}$/i;

export default auth((req) => {
  const { pathname } = req.nextUrl;

  if (pathname.startsWith("/products")) {
    // Files in public/products (product photos) are not pages: let Next serve them.
    if (STATIC_FILE.test(pathname)) return NextResponse.next();
    if (isKnownProductPath(pathname)) return NextResponse.next();
    const url = req.nextUrl.clone();
    url.pathname = NOT_FOUND_PATH;
    return NextResponse.rewrite(url);
  }

  const isLogin = pathname === "/admin/login";
  const isAdmin = pathname.startsWith("/admin");

  if (!isAdmin) {
    return NextResponse.next();
  }

  const isAuthed = Boolean(req.auth?.user);

  if (!isAuthed && !isLogin) {
    const url = req.nextUrl.clone();
    url.pathname = "/admin/login";
    url.searchParams.set("callbackUrl", pathname);
    return NextResponse.redirect(url);
  }

  if (isAuthed && isLogin) {
    const url = req.nextUrl.clone();
    url.pathname = "/admin";
    url.search = "";
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
});

export const config = {
  matcher: ["/admin/:path*", "/products", "/products/:path*"],
};
