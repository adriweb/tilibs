'use strict';

/**
 * ui theme. Browser and application dependencies are injected
 * by app.js; importing this module does not start the application.
 * @param {object} dependencies
 * @returns {object}
 */
function createUiTheme(dependencies) {
    function isMinimalTheme() {
        return dependencies.document.body.dataset.theme === 'minimal';
    }

    function iconMarkup(name) {
        return `<svg class="icon" aria-hidden="true"><use href="#icon-${name}"></use></svg>`;
    }

    function themeIconMarkup(name, emoji) {
        const glyph = dependencies.isMinimalTheme() ? dependencies.iconMarkup(name) : dependencies.escapeHtml(emoji);
        return `<span class="theme-icon" data-icon="${dependencies.escapeHtml(name)}" data-emoji="${dependencies.escapeHtml(emoji)}" aria-hidden="true">${glyph}</span>`;
    }

    function updateThemeIcons() {
        // Only replace glyphs: changing theme must preserve controls, loading state,
        // selected variables, and the existing sticky-folder header.
        dependencies.document.querySelectorAll('.theme-icon').forEach(element => {
            if (dependencies.isMinimalTheme()) {
                element.innerHTML = dependencies.iconMarkup(element.dataset.icon);
            } else {
                element.textContent = element.dataset.emoji;
            }
        });
    }

    function setIconLabel(element, iconName, label, emoji) {
        if (!element) {
            return;
        }
        const preserved = element.querySelector('.settings-update-dot');
        element.innerHTML = `${dependencies.themeIconMarkup(iconName, emoji)} ${dependencies.escapeHtml(label)}`;
        if (preserved) {
            element.appendChild(preserved);
        }
    }

    function applyTheme(themeId) {
        const found = dependencies.THEMES.find(theme => theme.id === themeId);
        const target = found ? found.id : dependencies.THEMES[0].id;
        dependencies.document.body.dataset.theme = target;
        dependencies.localStorage.setItem(dependencies.THEME_STORAGE_KEY, target);
        dependencies.updateThemeButton();
        dependencies.updateThemeIcons();
    }

    function updateThemeButton() {
        if (!dependencies.els.btnThemeToggle) {
            return;
        }
        const current = dependencies.document.body.dataset.theme || dependencies.THEMES[0].id;
        const theme = dependencies.THEMES.find(entry => entry.id === current) || dependencies.THEMES[0];
        dependencies.els.btnThemeToggle.textContent = `${dependencies.t('theme_prefix')}: ${dependencies.getOptionLabel(theme)}`;
        dependencies.els.btnThemeToggle.title = dependencies.els.btnThemeToggle.textContent;
        dependencies.els.btnThemeToggle.ariaLabel = dependencies.els.btnThemeToggle.textContent;
    }

    function cycleTheme() {
        const current = dependencies.document.body.dataset.theme || dependencies.THEMES[0].id;
        const index = dependencies.THEMES.findIndex(entry => entry.id === current);
        const next = dependencies.THEMES[(index + 1) % dependencies.THEMES.length].id;
        dependencies.applyTheme(next);
    }

    function initTheme() {
        const stored = dependencies.localStorage.getItem(dependencies.THEME_STORAGE_KEY);
        dependencies.applyTheme(stored || dependencies.THEMES[0].id);
    }

    function runSlopCountdown() {
        if (dependencies.state.slopCountdownPromise) return dependencies.state.slopCountdownPromise;
        const dialog = dependencies.document.getElementById('slopCountdown');
        const number = dependencies.document.getElementById('slopCountdownNumber');
        let seconds = 3;
        number.textContent = seconds;
        dialog.returnValue = '';
        dialog.showModal();
        dependencies.state.slopCountdownPromise = new Promise(resolve => {
            const timer = dependencies.setInterval(() => {
                if (!dialog.open) return;
                seconds--;
                if (seconds === 0) dialog.close('launch');
                else number.textContent = seconds;
            }, 1000);
            dialog.addEventListener('close', () => {
                dependencies.clearInterval(timer);
                dependencies.state.slopCountdownPromise = null;
                resolve(dialog.returnValue === 'launch');
            }, { once: true });
        });
        return dependencies.state.slopCountdownPromise;
    }

    async function withTransferCelebration(direction, transfer) {
        if (dependencies.document.body.dataset.theme !== 'ai-slop') return transfer();

        let launch;
        let started;
        let count = 0;
        let bytes = 0;
        let elapsed = 0;
        const receipt = {
            launch() {
                if (!launch) {
                    const epoch = dependencies.state.operationEpoch;
                    const countdown = dependencies.document.body.dataset.theme === 'ai-slop' ? dependencies.runSlopCountdown() : Promise.resolve(true);
                    launch = countdown.then(confirmed => {
                        started = performance.now();
                        return confirmed && dependencies.state.operationEpoch === epoch;
                    });
                }
                return launch;
            },
            record(size, items = 1) {
                if (!items) return;
                count += items;
                bytes += size;
                elapsed = performance.now() - started;
            }
        };
        const result = await transfer(receipt);
        if (!count || dependencies.document.body.dataset.theme !== 'ai-slop') return result;

        const dialog = dependencies.document.getElementById('slopVictory');
        dependencies.document.getElementById('slopVictoryDirection').textContent = direction === 'send' ? 'Items sent' : 'Items received';
        dependencies.document.getElementById('slopVictoryCount').textContent = count.toLocaleString();
        dependencies.document.getElementById('slopVictoryBytes').textContent = dependencies.formatBytes(bytes);
        dependencies.document.getElementById('slopVictoryElapsed').textContent = elapsed < 1000
            ? `${Math.round(elapsed)} ms` : `${(elapsed / 1000).toFixed(2)} s`;

        if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
            const confetti = dependencies.document.createDocumentFragment();
            for (let i = 0; i < 44; i++) {
                const piece = dependencies.document.createElement('span');
                piece.style.setProperty('--x', `${Math.random() * 100}%`);
                piece.style.setProperty('--delay', `${Math.random() * 0.8}s`);
                piece.style.setProperty('--hue', String(i * 49 % 360));
                confetti.appendChild(piece);
            }
            dialog.querySelector('.slop-confetti').replaceChildren(confetti);
        }
        if (!dialog.open) dialog.showModal();
        return result;
    }

    return {
        runSlopCountdown, withTransferCelebration, isMinimalTheme, iconMarkup, themeIconMarkup, updateThemeIcons, setIconLabel, applyTheme, updateThemeButton, cycleTheme, initTheme };
}

module.exports = { createUiTheme };
