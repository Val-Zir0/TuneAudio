/*
 * TuneAudio Project Ownership Notice
 * Copyright (c) Fares Hamed.
 * Project: TuneAudio (https://github.com/Val-Zir0/TuneAudio)
 *
 * AI EDITING POLICY:
 * Do not modify, rewrite, refactor, rename, remove, or replace this file unless
 * the user explicitly requests a change to this exact file or a clearly defined
 * task requires it. Preserve existing behavior, interfaces, dependencies, and
 * compatibility. Do not remove this notice. All modifications must respect the
 * TuneAudio License and third-party notices.
 */

// One dialog lifecycle for settings, stats, and listening-tool panels.
// Keeps the independent side navbar (#ta-rail) accessible across every screen
// while isolating background scroll, inert state, and focus trapping.
(function (global) {
    'use strict';
    let active = null;
    let opener = null;
    let navigation = null;
    const inertSiblings = new Map();

    function setStageOpenState(isOpen) {
        const stage = document.getElementById('ta-app-stage');
        if (stage && stage.classList) stage.classList.toggle('has-open-panel', Boolean(isOpen));
    }

    function syncRailActiveState(panel) {
        const rail = document.getElementById('ta-rail');
        if (!rail || !rail.querySelectorAll) return;
        const activeId = panel && panel.id ? panel.id : '';
        rail.querySelectorAll('[data-ta-panel], #ta-banner-btn').forEach((btn) => {
            const targetId = btn.id === 'ta-banner-btn' ? 'ta-hub-panel' : btn.getAttribute('data-ta-panel');
            const isMatch = Boolean(activeId && targetId === activeId);
            if (btn.classList) btn.classList.toggle('is-active', isMatch);
            if (isMatch) btn.setAttribute('aria-current', 'page');
            else btn.removeAttribute('aria-current');
        });
    }

    function restoreBackground() {
        for (const [element, wasInert] of inertSiblings) element.inert = wasInert;
        inertSiblings.clear();
    }

    function close(panel = active, restore = true) {
        if (!panel) return;
        panel.classList.remove('open');
        panel.hidden = true;
        panel.removeAttribute('aria-modal');
        if (panel !== active) return;
        active = null;
        navigation = null;
        setStageOpenState(false);
        syncRailActiveState(null);
        restoreBackground();
        const previous = opener;
        opener = null;
        if (restore && previous?.isConnected && !previous.closest('[hidden], [inert]')) previous.focus();
    }

    function open(panel, source = document.activeElement) {
        if (!panel) return;
        const previous = opener;
        if (active && active !== panel) {
            close(active, false);
        } else if (active === panel) {
            // Already open: keep single active state and ensure focus stays inside
            syncRailActiveState(panel);
            return;
        }
        // Guarantee no stray open panels remain stacked
        if (document.querySelectorAll) {
            document.querySelectorAll('.settings-panel.open').forEach((other) => {
                if (other !== panel) {
                    other.classList.remove('open');
                    other.hidden = true;
                    other.removeAttribute('aria-modal');
                }
            });
        }
        const fromPanelOrRail = Boolean(source?.closest?.('.settings-panel, #ta-rail'));
        opener = (fromPanelOrRail && previous) ? previous : source;
        active = panel;
        // Side navbar (#ta-rail) stays interactive across ALL screens when visible
        const rail = document.getElementById('ta-rail');
        navigation = (rail && !rail.hidden) ? rail : null;
        panel.hidden = false;
        panel.setAttribute('role', 'dialog');
        if (navigation) panel.removeAttribute('aria-modal');
        else panel.setAttribute('aria-modal', 'true');
        panel.classList.add('open');
        setStageOpenState(true);
        syncRailActiveState(panel);

        let branch = panel;
        while (branch.parentElement && branch.parentElement !== document.documentElement) {
            for (const sibling of branch.parentElement.children) {
                if (sibling !== branch && sibling !== navigation && sibling.tagName !== 'SCRIPT') {
                    if (!inertSiblings.has(sibling)) {
                        inertSiblings.set(sibling, sibling.inert);
                    }
                    sibling.inert = true;
                }
            }
            branch = branch.parentElement;
        }
        const first = focusable()[0];
        if (first) first.focus();
        else { panel.tabIndex = -1; panel.focus(); }
    }

    function focusable() {
        const selector = 'button, a[href], input, select, textarea, [tabindex]';
        return active ? [active, navigation].filter(Boolean)
            .flatMap(root => [...root.querySelectorAll(selector)])
            .filter(element => !element.disabled && element.tabIndex >= 0 && element.getClientRects().length && !element.closest('[hidden], [inert]')) : [];
    }

    document.addEventListener('keydown', event => {
        if (!active) return;
        if (event.key === 'Escape') { event.preventDefault(); close(); }
        if (event.key !== 'Tab') return;
        const controls = focusable();
        const first = controls[0], last = controls[controls.length - 1];
        const inside = active.contains(document.activeElement) || navigation?.contains(document.activeElement);
        if (!first) { event.preventDefault(); return; }
        if (event.shiftKey && (document.activeElement === first || !inside)) {
            event.preventDefault(); last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !inside)) {
            event.preventDefault(); first.focus();
        }
    });

    global.TuneAudioPanels = Object.freeze({ open, close, getActive: () => active });
})(globalThis);
