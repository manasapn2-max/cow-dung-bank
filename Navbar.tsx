import { Menu, X } from 'lucide-react';
import { useState } from 'react';

export type AppRoute = 'home' | 'portal' | 'admin';

interface NavbarProps {
  activeRoute: AppRoute;
  onNavigate: (route: AppRoute) => void;
  onQuickRegister: () => void;
}

export function Navbar({ activeRoute, onNavigate, onQuickRegister }: NavbarProps) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const linkClass = (route: AppRoute) =>
    `text-sm font-medium transition-colors whitespace-nowrap shrink-0 py-1 border-b-2 cursor-pointer ${
      activeRoute === route
        ? 'text-[#1B4332] border-[#1B4332]'
        : 'text-[#1F2937]/75 border-transparent hover:text-[#1B4332]'
    }`;

  const handleNav = (route: AppRoute) => {
    setMobileOpen(false);
    onNavigate(route);
  };

  return (
    <header className="sticky top-0 z-40 bg-[#FAF9F6]/95 backdrop-blur-sm border-b border-stone-200/80">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
        {/* Zone 1: Single text element wordmark */}
        <button
          type="button"
          onClick={() => handleNav('home')}
          className="text-lg font-bold tracking-tight text-[#1B4332] whitespace-nowrap shrink-0 cursor-pointer font-display text-left"
        >
          Digital Cow Dung Bank
        </button>

        {/* Zone 2: Three clean single-line text links */}
        <nav
          aria-label="Primary navigation"
          className="hidden md:flex items-center gap-8"
        >
          <button
            type="button"
            onClick={() => handleNav('home')}
            className={linkClass('home')}
          >
            Home
          </button>
          <button
            type="button"
            onClick={() => handleNav('portal')}
            className={linkClass('portal')}
          >
            Farmer Portal
          </button>
          <button
            type="button"
            onClick={() => handleNav('admin')}
            className={linkClass('admin')}
          >
            Admin
          </button>
        </nav>

        {/* Zone 3: 1 primary action */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => {
              setMobileOpen(false);
              onQuickRegister();
            }}
            className="hidden sm:inline-flex items-center justify-center px-4 py-2 text-sm font-medium text-white bg-[#1B4332] rounded-xl hover:bg-[#153527] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Register Biomass
          </button>

          <button
            type="button"
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileOpen}
            onClick={() => setMobileOpen((prev) => !prev)}
            className="md:hidden inline-flex items-center justify-center w-11 h-11 rounded-xl text-[#1F2937] hover:bg-stone-200/60 transition-colors cursor-pointer"
          >
            {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {mobileOpen && (
        <div className="md:hidden border-t border-stone-200/80 bg-[#FAF9F6] px-4 py-3 space-y-1">
          <button
            type="button"
            onClick={() => handleNav('home')}
            className={`w-full text-left px-3 py-2.5 rounded-xl text-sm font-medium cursor-pointer ${
              activeRoute === 'home'
                ? 'bg-[#1B4332]/10 text-[#1B4332]'
                : 'text-[#1F2937] hover:bg-stone-200/50'
            }`}
          >
            Home
          </button>
          <button
            type="button"
            onClick={() => handleNav('portal')}
            className={`w-full text-left px-3 py-2.5 rounded-xl text-sm font-medium cursor-pointer ${
              activeRoute === 'portal'
                ? 'bg-[#1B4332]/10 text-[#1B4332]'
                : 'text-[#1F2937] hover:bg-stone-200/50'
            }`}
          >
            Farmer Portal
          </button>
          <button
            type="button"
            onClick={() => handleNav('admin')}
            className={`w-full text-left px-3 py-2.5 rounded-xl text-sm font-medium cursor-pointer ${
              activeRoute === 'admin'
                ? 'bg-[#1B4332]/10 text-[#1B4332]'
                : 'text-[#1F2937] hover:bg-stone-200/50'
            }`}
          >
            Admin
          </button>
        </div>
      )}
    </header>
  );
}
