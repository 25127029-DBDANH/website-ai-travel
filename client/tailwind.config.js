// One family for every role. --font-cjk is set per language in styles.css, so Japanese never
// borrows Chinese glyph shapes.
const family = ['"Be Vietnam Pro"', '"Be Vietnam Pro Fallback"', '"Be Vietnam Pro Fallback Android"', 'var(--font-cjk)', 'system-ui', 'sans-serif'];

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    // The whole type scale (roles and rules: DESIGN.md, section Typography). It replaces Tailwind's
    // scale on purpose: a size that is not listed here does not exist. test/typography.test.js keeps
    // it that way. Sizes are rem so they follow the reader's browser font size.
    fontSize: {
      xs: ['0.75rem', '1.5'], // 12  labels, metadata, badges: never a sentence
      sm: ['0.875rem', '1.5'], // 14  reading text, buttons, form labels
      base: ['1rem', '1.5'], // 16  inputs, card titles, lead text
      xl: ['1.25rem', '1.35'], // 20  dialog and section titles
      '2xl': ['1.5rem', '1.3'], // 24  page title, key figure
      headline: ['clamp(1.5rem, 1.25rem + 0.85vw, 1.875rem)', '1.25'], // 24-30  title of a marketing page or hero
      display: ['clamp(2rem, 1.25rem + 2.9vw, 3.25rem)', '1.2'] // 32-52  landing section title
    },
    // 800 is kept for the landing signboard and the map pins.
    fontWeight: { normal: '400', medium: '500', semibold: '600', bold: '700', extrabold: '800' },
    lineHeight: { none: '1', tight: '1.25', snug: '1.375', normal: '1.5', relaxed: '1.625' },
    letterSpacing: { tight: 'var(--tracking-tight)', normal: '0', caps: 'var(--tracking-caps)' },
    // Same breakpoints as Tailwind's (640, 768, 1024, 1280, 1536px), in em: someone who reads at 200%
    // text gets the phone layout instead of a desktop header with its menu printed over the buttons.
    screens: { sm: '40em', md: '48em', lg: '64em', xl: '80em', '2xl': '96em' },
    fontFamily: { sans: family, display: family },
    extend: {
      colors: {
        brand: {
          50: '#eff6ff',
          100: '#dbeafe',
          200: '#bfdbfe',
          300: '#93c5fd',
          400: '#60a5fa',
          500: '#3b82f6',
          600: '#2563eb',
          700: '#1d4ed8',
          800: '#1e40af',
          900: '#1e3a8a'
        },
        accent: {
          50: '#fff7ed',
          100: '#ffedd5',
          200: '#fed7aa',
          300: '#fdba74',
          400: '#fb923c',
          500: '#f97316',
          600: '#ea580c',
          700: '#c2410c'
        },
        vn: {
          lacquer: '#C0392B',
          'lacquer-hover': '#A93224',
          'lacquer-deep': '#8E2A20',
          'lacquer-soft': '#E8A79F',
          saffron: '#F1A33C',
          'saffron-soft': '#F8D9A8',
          jade: '#2E8B72',
          'jade-ink': '#1F5E4D',
          'jade-soft': '#B5DCCE',
          lotus: '#F5A9BC',
          'lotus-soft': '#FBE3EA',
          paper: '#F4EEE2',
          'paper-hi': '#FAF6EE',
          'paper-2': '#EAE1D0',
          rule: '#D6CBB8',
          map: '#EEE9DF',
          ink: '#1D1915',
          'ink-2': '#463C34',
          muted: '#5C5046',
          'dot-food': '#C9893A',
          'dot-other': '#9E9485'
        }
      },
      boxShadow: {
        soft: '0 16px 40px -24px rgba(15, 23, 42, 0.24)',
        card: '0 8px 24px -18px rgba(15, 23, 42, 0.2)',
        lift: '0 1px 2px rgb(15 23 42 / 0.06), 0 8px 24px -8px rgb(15 23 42 / 0.12)',
        glow: '0 1px 2px rgba(15, 23, 42, 0.08)'
      },
      borderRadius: {
        '4xl': '2rem'
      },
      transitionTimingFunction: {
        'out-strong': 'cubic-bezier(0.23, 1, 0.32, 1)',
        'in-out-strong': 'cubic-bezier(0.77, 0, 0.175, 1)'
      },
      keyframes: {
        'fade-up': {
          '0%': { opacity: '0', transform: 'translateY(14px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' }
        },
        float: {
          '0%, 100%': { transform: 'translateY(0)' },
          '50%': { transform: 'translateY(-10px)' }
        },
        'pulse-soft': {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.45' }
        },
        shimmer: {
          '100%': { transform: 'translateX(100%)' }
        },
        'bounce-dot': {
          '0%, 80%, 100%': { transform: 'translateY(0)', opacity: '0.4' },
          '40%': { transform: 'translateY(-5px)', opacity: '1' }
        },
        marquee: {
          '0%': { transform: 'translateX(0)' },
          '100%': { transform: 'translateX(-50%)' }
        }
      },
      animation: {
        'fade-up': 'fade-up 0.55s cubic-bezier(0.23, 1, 0.32, 1) both',
        float: 'float 7s ease-in-out infinite',
        'pulse-soft': 'pulse-soft 2s ease-in-out infinite',
        shimmer: 'shimmer 1.8s infinite',
        'bounce-dot': 'bounce-dot 1.2s infinite',
        marquee: 'marquee 45s linear infinite'
      }
    }
  },
  plugins: []
};
