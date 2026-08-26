---
name: Blink Studio
description: Tactile, warm-paper thermal printer workshop studio
colors:
  primary: "#ee6437"
  primary-dark: "#d9471b"
  secondary: "#c8f04b"
  tertiary: "#5d83fa"
  neutral-ink: "#181713"
  neutral-paper: "#f6f0e4"
  neutral-paper-deep: "#e9dfce"
  neutral-cream: "#fffdf7"
  neutral-muted: "#777168"
  line: "rgba(24, 23, 19, 0.16)"
typography:
  display:
    fontFamily: 'Georgia, "Times New Roman", serif'
    fontSize: "clamp(52px, 6.5vw, 100px)"
    fontWeight: 500
    lineHeight: 0.8
    letterSpacing: "-0.055em"
  headline:
    fontFamily: "Arial, Helvetica, sans-serif"
    fontSize: "18px"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.04em"
  body:
    fontFamily: "Arial, Helvetica, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.65
  label:
    fontFamily: "var(--font-geist-mono), monospace"
    fontSize: "10px"
    fontWeight: 700
    letterSpacing: "0.18em"
rounded:
  sm: "8px"
  md: "9px"
  lg: "13px"
  full: "9999px"
spacing:
  xs: "8px"
  sm: "12px"
  md: "20px"
  lg: "30px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "#ffffff"
    rounded: "{rounded.md}"
    padding: "14px 16px"
  button-secondary:
    backgroundColor: "{colors.neutral-ink}"
    textColor: "#ffffff"
    rounded: "{rounded.md}"
    padding: "10px 15px"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.neutral-ink}"
    rounded: "{rounded.sm}"
    padding: "8px 12px"
---

# Design System: Blink Studio

## Overview

**Creative North Star: "The Analog Print Lab"**

Blink Studio blends the gritty charm of analog thermal receipt printing and physical zine workshops with the sleek, immediate feedback of modern client-side Web Bluetooth tools. Surfaces rest on warm, fibrous paper tones (`#f6f0e4`) contrasted by high-density graphic ink (`#181713`) and vivid bursts of energetic vermilion (`#ee6437`) and acid chartreuse (`#c8f04b`).

**Key Characteristics:**
- Tactile, neobrutalist offset shadow mechanics (`4px 4px 0 #181713`).
- Warm editorial typography juxtaposing bold grotesque sans-serif with delicate italic Georgia serif accents and technical monospace counters.
- 3-column tactile instrument workbench layout with precise step indicators.

## Colors

The palette grounds the interface in physical paper stock, stamped printer ink, and electric diagnostic accents.

### Primary
- **Vermilion Print Flame** (`#ee6437`): Primary CTA, active selections, brand accent, and high-priority states.
- **Deep Vermilion** (`#d9471b`): Active press states, error highlights, and high-heat density steps.

### Secondary
- **Acid Chartreuse** (`#c8f04b`): High-voltage electric accent used in brand mark notches, button spark icons, and subtle ambient glows.

### Tertiary
- **Signal Blue** (`#5d83fa`): Focus rings, info notifications, and diagnostic readouts.

### Neutral
- **Thermal Carbon Ink** (`#181713`): Primary typography, borders, hard offset shadows, and structural framing.
- **Warm Paper Stock** (`#f6f0e4`): Root page background tone.
- **Sunlit Cream** (`#fffdf7`): Panel containers, workspace cards, and receipt surfaces.
- **Muted Kraft** (`#777168`): Secondary metadata, captions, and range labels.
- **Engraving Line** (`rgba(24, 23, 19, 0.16)`): Thin structural borders and separators.

### Named Rules
**The Hard Ink Shadow Rule.** Interactive tactile elements use crisp, non-blurred offset shadows (`box-shadow: 4px 4px 0 var(--ink)`) rather than diffuse ambient blurs, depressing by 2px on active hover/press.

## Typography

**Display Font:** Georgia, "Times New Roman", serif (italic for emphasis)
**Body Font:** Arial, Helvetica, sans-serif
**Label/Mono Font:** Geist Mono, monospace

### Hierarchy
- **Display** (500 italic, `clamp(52px, 6.5vw, 100px)`, 0.8): Hero typographic focal points.
- **Headline** (700, `18px`, 1.2): Section and panel headers.
- **Body** (400, `14px`, 1.65): Explanatory copy and instructions.
- **Label** (700 uppercase, `9px-10px`, letter-spacing `0.18em`): Step numbers, badges, and diagnostic labels.

## Layout

A 3-column workbench architecture structured as:
1. **Left: Step 01 Format & Tools (Canvas controls, drawing, adjustment)**
2. **Center: Live Canvas Stage (Interactive 384-dot drawing and drop target)**
3. **Right: Step 02 Print Output (Receipt preview, density, copy count, and Web Bluetooth trigger)**

Responsive down to single-column vertical flow on mobile screens.

## Elevation & Depth

Surfaces rely on flat tonal paper layering accented by crisp physical hard drop-shadows on key interactive buttons and receipt paper cutouts.

## Shapes

- Corner radius: `8px` to `13px` for panels and buttons; `50%` for circular step counters and badges.
- Borders: `1px solid rgba(24, 23, 19, 0.16)`.
- Jagged zigzag receipt tear-off edges (`linear-gradient(135deg, transparent 5px, white 0)`).

## Components

### Buttons
- **Primary Print Action:** Solid vermilion `#ee6437`, white bold label, hard `4px 4px 0 #181713` shadow.
- **Tool / Format Toggles:** Transparent background, `1px solid var(--line)`, active state shifts to `#181713` with white text.
- **Quiet Button:** Minimal outline pill with hover inversion.

### Cards & Panels
- Soft translucent cream background (`rgba(255, 253, 247, 0.62)`) with thin line dividers and rounded circular step icons.

## Do's and Don'ts

### Do:
- **Do** preserve the tactile paper and ink atmosphere across all controls.
- **Do** use monospace uppercase for hardware diagnostics, byte counters, and step markers.
- **Do** maintain the 384-dot raster preview fidelity with 1:1 binary dithering feedback.

### Don't:
- **Don't** introduce generic dark-mode blue neon gradients that clash with the physical print lab aesthetic.
- **Don't** use soft generic floating drop shadows; stick to crisp ink offsets and paper cut layering.
