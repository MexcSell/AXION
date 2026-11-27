import { SlidersHorizontal, UsersRound, MessagesSquare, Sparkles, Crosshair, PanelLeft, Palette, ScanFace, Accessibility, Globe } from 'lucide-react';

/**
 * One icon per Settings tab, in the order of ROUTE_TABS.settings (General, Users, AI Chat, Evolution, Forecasts, Navigation,
 * Appearance, Avatars & Faces, Accessibility, Browser). Positional: a tab inserted in ROUTE_TABS needs its icon inserted here.
 * Kept free of `@/` aliases so the server tests can count it against the tabs.
 */
export const SETTINGS_ICONS = [SlidersHorizontal, UsersRound, MessagesSquare, Sparkles, Crosshair, PanelLeft, Palette, ScanFace, Accessibility, Globe];
