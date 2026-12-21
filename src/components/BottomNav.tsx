'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Home, PlusSquare, History } from 'lucide-react';

const tabs = [
  { href: '/', label: '库存', icon: Home },
  { href: '/capture', label: '入库', icon: PlusSquare },
  { href: '/history', label: '历史', icon: History },
];

export function BottomNav() {
  const pathname = usePathname();
  return (
    <nav className="fixed bottom-0 left-1/2 z-30 w-full max-w-[480px] -translate-x-1/2 border-t border-[#e6ece7] bg-white/95 backdrop-blur pb-safe">
      <div className="grid grid-cols-3 h-14">
        {tabs.map(({ href, label, icon: Icon }) => {
          const active =
            href === '/'
              ? pathname === '/'
              : pathname === href || pathname.startsWith(href + '/');
          return (
            <Link
              key={href}
              href={href}
              className={`flex flex-col items-center justify-center gap-0.5 text-xs transition-colors ${
                active ? 'text-[#4e8c62] font-semibold' : 'text-[#66736a]'
              }`}
            >
              <Icon className="h-5 w-5" strokeWidth={active ? 2.2 : 1.8} />
              <span>{label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
