import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

export function middleware(request: NextRequest) {
  const userId = request.cookies.get('userId')?.value;
  const userRole = request.cookies.get('userRole')?.value;
  const { pathname } = request.nextUrl;

  // 1. If trying to access admin pages without being logged in
  if (pathname.startsWith('/admin') && !userId) {
    return NextResponse.redirect(new URL('/login', request.url));
  }

  // 2. If trying to access admin pages with a non-admin role (only ADMIN and VIEWER allowed)
  if (pathname.startsWith('/admin') && userId && userRole && userRole !== 'ADMIN' && userRole !== 'VIEWER') {
    return NextResponse.redirect(new URL('/dashboard', request.url));
  }

  // 3. If already logged in and trying to access login page
  if (pathname === '/login' && userId) {
    // Route to the correct default page based on role
    if (userRole === 'ADMIN' || userRole === 'VIEWER') {
      return NextResponse.redirect(new URL('/admin/dashboard', request.url));
    }
    return NextResponse.redirect(new URL('/dashboard', request.url));
  }

  return NextResponse.next();
}

// Only run middleware on admin and login routes
export const config = {
  matcher: ['/admin/:path*', '/login'],
};