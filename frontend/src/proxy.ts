import { NextResponse, type NextRequest } from "next/server";
import { jwtVerify } from "jose";
import { JWT_COOKIE_NAME } from "./lib/auth";

const STATIC_ASSET_REGEX =
  /\.(png|jpg|jpeg|svg|ico|css|js|woff2|webp|gif|map)$/i;

function isPublicPath(pathname: string): boolean {
  if (
    pathname.startsWith("/login") ||
    pathname.startsWith("/auth/callback") ||
    pathname.startsWith("/_next") ||
    pathname.startsWith("/brand") ||
    pathname === "/favicon.ico"
  ) {
    return true;
  }
  return STATIC_ASSET_REGEX.test(pathname);
}

// `request.nextUrl` ja vem sem o basePath no pathname e o devolve ao serializar;
// `new URL("/login", request.url)` jogaria o usuario na raiz do host (outra app).
function loginUrl(request: NextRequest) {
  const url = request.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  return url;
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (isPublicPath(pathname)) {
    return NextResponse.next();
  }

  const token = request.cookies.get(JWT_COOKIE_NAME)?.value;
  if (!token) {
    return NextResponse.redirect(loginUrl(request));
  }

  const secret = process.env.JWT_SECRET_KEY;
  if (secret) {
    try {
      await jwtVerify(token, new TextEncoder().encode(secret));
    } catch {
      const response = NextResponse.redirect(loginUrl(request));
      response.cookies.delete(JWT_COOKIE_NAME);
      return response;
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
