import React from 'react';
import { AppScreen } from '../modules/board/types';
import { Blocks, Compass, Crosshair, Layers, Upload } from 'lucide-react';

interface NavigationChromeProps {
  activeScreen: AppScreen;
  onNavigate: (screen: AppScreen) => void;
  onTriggerUpload: () => void;
  children: React.ReactNode;
}

const NAV_ITEMS: Array<{
  id: AppScreen;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'home', label: 'Board', icon: Compass },
  { id: 'positions', label: 'Positions', icon: Layers },
  { id: 'shots', label: 'Shots', icon: Crosshair },
  { id: 'modules', label: 'Modules', icon: Blocks },
];

export const NavigationChrome: React.FC<NavigationChromeProps> = ({
  activeScreen,
  onNavigate,
  onTriggerUpload,
  children,
}) => {
  return (
    <div className="min-h-screen bg-[#081C15] text-[#F5F2E8] flex flex-col">
      {/* Desktop Top Bar — strict 3-zone contract */}
      <header className="hidden md:block sticky top-0 z-30 bg-[#081C15]/95 backdrop-blur-md border-b border-[#1F4A3A]">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line brand wordmark */}
          <button
            type="button"
            onClick={() => onNavigate('home')}
            className="text-lg font-bold tracking-tight text-[#F5F2E8] whitespace-nowrap shrink-0 cursor-pointer hover:text-[#D99B3C] transition-colors"
          >
            Carrom AI Assistant
          </button>

          {/* Zone 2: 4 concise single-line nav links */}
          <nav className="flex items-center gap-7" aria-label="Primary navigation">
            {NAV_ITEMS.map((item) => {
              const active = activeScreen === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  className={`py-1 text-sm font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors cursor-pointer ${
                    active
                      ? 'text-[#F5F2E8] border-[#D99B3C]'
                      : 'text-[#9BB5A8] border-transparent hover:text-[#F5F2E8] hover:border-[#1F4A3A]'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: 1 primary action */}
          <button
            type="button"
            onClick={onTriggerUpload}
            className="inline-flex items-center gap-2 px-4 min-h-[40px] rounded-lg bg-[#D99B3C] hover:bg-[#E5AA4C] text-[#081C15] text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload className="w-4 h-4" />
            Upload Board Image
          </button>
        </div>
      </header>

      {/* Mobile Compact Top App Bar (52px) */}
      <header className="md:hidden sticky top-0 z-30 h-[52px] bg-[#081C15]/95 backdrop-blur-md border-b border-[#1F4A3A] px-4 flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => onNavigate('home')}
          className="text-base font-bold tracking-tight text-[#F5F2E8] truncate whitespace-nowrap cursor-pointer"
        >
          Carrom AI Assistant
        </button>
        <button
          type="button"
          onClick={onTriggerUpload}
          className="inline-flex items-center gap-1.5 px-3 min-h-[36px] rounded-lg bg-[#D99B3C] text-[#081C15] text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Upload className="w-3.5 h-3.5" />
          Upload
        </button>
      </header>

      {/* Main Content Container */}
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-5 sm:py-7 pb-24 md:pb-12">
        {children}
      </main>

      {/* Quiet Desktop Footer */}
      <footer className="hidden md:block border-t border-[#1F4A3A]/70 py-5 px-6">
        <div className="max-w-7xl mx-auto flex items-center justify-between text-xs text-[#739083]">
          <span>Carrom AI Assistant · Modular Board Recognition & Shot Geometry</span>
          <span>Gemini Vision via secure server proxy · Offline Local CV fallback available</span>
        </div>
      </footer>

      {/* Mobile Fixed Bottom Tab Bar (60px + safe area; total sticky ~112px < 15% of mobile viewport) */}
      <nav
        aria-label="Mobile bottom navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#081C15]/95 backdrop-blur-md border-t border-[#1F4A3A] pb-safe"
      >
        <div className="grid grid-cols-4 h-[56px]">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeScreen === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                className={`flex flex-col items-center justify-center gap-1 min-h-[44px] transition-colors cursor-pointer ${
                  active ? 'text-[#D99B3C]' : 'text-[#9BB5A8]'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[11px] font-medium leading-none">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
};
