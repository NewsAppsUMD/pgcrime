// Crime Statistics Dashboard Application

// Chart colors (validated for color-blind separation). The current period is
// always blue and the comparison period orange; series lines use a fixed order.
const COLORS = {
    current: '#257de0',
    previous: '#f47230',
    total: '#257de0',
    violent: '#f47230',
    property: '#00b894',
    grid: '#e6e6e6',
    text: '#5c5c5c',
};

// Parent of each sub-category, as laid out in the county's report.
const PARENTS = {
    'Rape': 'Sex Offense', 'Fondling': 'Sex Offense',
    'Commercial Robbery': 'Robbery', 'Residential Robbery': 'Robbery', 'Citizen Robbery': 'Robbery',
    'Non-Fatal Shooting': 'Assault', 'Assault (Other Weapon)': 'Assault', 'Assault (No Weapon)': 'Assault',
    'DV Non-Fatal Shooting': 'Domestic Violence', 'DV Assault (Other Weapon)': 'Domestic Violence',
    'DV Assault (No Weapon)': 'Domestic Violence',
    'Commercial Burglary': 'Burglary', 'Residential Burglary': 'Burglary', 'Other Burglary': 'Burglary',
    'Theft from Auto': 'Larceny', 'Other Theft': 'Larceny',
};
const TOTAL_ROWS = new Set(['Total Crime', 'Violent Crime Total', 'Property Crime Total']);

if (window.Chart) {
    Chart.defaults.font.family = "'PT Sans', 'Helvetica Neue', Arial, sans-serif";
    Chart.defaults.font.size = 13;
    Chart.defaults.color = COLORS.text;
    Chart.defaults.borderColor = COLORS.grid;
    Chart.defaults.plugins.legend.labels.boxWidth = 12;
    Chart.defaults.plugins.legend.labels.boxHeight = 12;
    Chart.defaults.plugins.legend.align = 'start';
    Chart.defaults.plugins.tooltip.backgroundColor = '#ffffff';
    Chart.defaults.plugins.tooltip.titleColor = '#1a1a1a';
    Chart.defaults.plugins.tooltip.bodyColor = '#1a1a1a';
    Chart.defaults.plugins.tooltip.borderColor = '#bdbdbd';
    Chart.defaults.plugins.tooltip.borderWidth = 1;
    Chart.defaults.elements.bar.borderRadius = 4;
    Chart.defaults.elements.bar.borderWidth = 0;
    Chart.defaults.elements.line.borderWidth = 2;
    Chart.defaults.elements.point.radius = 0;
    Chart.defaults.elements.point.hoverRadius = 5;
}

class CrimeDashboard {
    constructor() {
        this.data = null;
        this.availableDates = [];
        this.replayDates = [];
        this.lastCheck = null;
        this.charts = {};
        this.historicalChart = null;
        this.timeseries = null;
        this.dataCache = {};
        this.replayTimer = null;
        // Configure data path - can be overridden by setting window.DATA_PATH
        this.dataPath = window.DATA_PATH || '../data/json/';
        console.log('Dashboard initialized');
        console.log('Data path:', this.dataPath);
        console.log('Attempting to load from:', this.dataPath + 'manifest.json');
        this.init();
    }

    async init() {
        await this.loadAvailableDates();
        if (this.availableDates.length > 0) {
            await this.loadTimeseries();
            this.setupEventListeners();
            this.setupReplayControls();
            this.renderHistoricalTrendChart();
            await this.showDate(this.availableDates[0]);
        } else {
            this.showNoDataMessage();
        }
    }

    // Fetch with revalidation so browsers don't serve stale cached JSON
    // (e.g., an old manifest.json showing an outdated "Last updated" date).
    // 'no-cache' still honors ETag/Last-Modified, so unchanged files are cheap.
    fetchFresh(url) {
        return fetch(url, { cache: 'no-cache' });
    }

    async loadTimeseries() {
        try {
            const response = await this.fetchFresh(`${this.dataPath}timeseries.json`);
            if (response.ok) {
                this.timeseries = await response.json();
            } else {
                console.warn('Timeseries not available:', response.status);
            }
        } catch (e) {
            console.warn('Timeseries fetch failed:', e.message);
        }
    }

    async showDate(dateStr) {
        await this.loadData(dateStr);
        this.renderTopNumbers();
        this.renderTrendSummary();
        this.updateCharts();
        const category = document.getElementById('categoryFilter').value;
        this.renderTable(category);
        document.getElementById('dateSelect').value = dateStr;
        const slider = document.getElementById('replaySlider');
        if (slider) {
            slider.value = this.replayDates.indexOf(dateStr);
        }
    }

    showNoDataMessage() {
        const lastUpdated = document.getElementById('lastUpdated');
        lastUpdated.innerHTML = `
            <div class="error-message">
                <strong>No data files found</strong><br>
                Looking for JSON files at: ${this.dataPath}<br>
                <small>Please ensure crime data JSON files exist in the data/json directory.</small>
            </div>
        `;

        console.error('No data files found at:', this.dataPath);
        console.log('Tried to load files with format: YYYYMMDD.json');
        console.log('Example: 20260212.json for February 12, 2026');
    }

    async loadAvailableDates() {
        try {
            // Try to load from manifest file first (more reliable for static hosting)
            try {
                const manifestUrl = `${this.dataPath}manifest.json`;
                console.log('Fetching manifest from:', manifestUrl);
                const manifestResponse = await this.fetchFresh(manifestUrl);
                console.log('Manifest response status:', manifestResponse.status);
                if (manifestResponse.ok) {
                    const manifest = await manifestResponse.json();
                    this.availableDates = manifest.files
                        .map(f => f.replace('.json', ''))
                        .sort()
                        .reverse();
                    this.lastCheck = manifest.last_check || null;
                    this.populateDateSelector();
                    console.log('Loaded dates from manifest:', this.availableDates);
                    return;
                } else {
                    console.warn('Manifest returned status:', manifestResponse.status);
                }
            } catch (e) {
                console.warn('Manifest fetch failed:', e.message);
                console.log('Falling back to file probing');
            }

            // Fallback: try to load the most recent files
            const dates = [];
            const today = new Date();

            // Try to load the last 30 days
            for (let i = 0; i < 30; i++) {
                const date = new Date(today);
                date.setDate(date.getDate() - i);
                const dateStr = this.formatDateForFile(date);

                try {
                    const response = await this.fetchFresh(`${this.dataPath}${dateStr}.json`);
                    if (response.ok) {
                        dates.push(dateStr);
                    }
                } catch (e) {
                    // File doesn't exist, continue
                }
            }

            this.availableDates = dates.sort().reverse();
            this.populateDateSelector();
        } catch (error) {
            console.error('Error loading available dates:', error);
        }
    }

    formatDateForFile(date) {
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        return `${year}${month}${day}`;
    }

    formatDateForDisplay(dateStr) {
        // Convert YYYYMMDD to readable format
        const year = dateStr.substring(0, 4);
        const month = dateStr.substring(4, 6);
        const day = dateStr.substring(6, 8);
        const date = new Date(year, parseInt(month) - 1, day);
        return date.toLocaleDateString('en-US', {
            weekday: 'long',
            year: 'numeric',
            month: 'long',
            day: 'numeric'
        });
    }

    populateDateSelector() {
        const select = document.getElementById('dateSelect');
        select.innerHTML = this.availableDates.map(date =>
            `<option value="${date}">${this.formatDateForDisplay(date)}</option>`
        ).join('');
    }

    async loadLatestData() {
        if (this.availableDates.length === 0) return;

        const latestDate = this.availableDates[0];
        await this.loadData(latestDate);
    }

    async loadData(dateStr) {
        try {
            if (this.dataCache[dateStr]) {
                this.data = this.dataCache[dateStr];
            } else {
                const response = await this.fetchFresh(`${this.dataPath}${dateStr}.json`);
                this.data = await response.json();
                this.dataCache[dateStr] = this.data;
            }

            // Update last updated text
            const lastUpdated = document.getElementById('lastUpdated');
            let html = `Last updated: ${this.formatDateForDisplay(dateStr)}`;
            // Only warn about missing reports when viewing the latest data
            if (dateStr === this.availableDates[0]) {
                html += this.getStalenessWarning(dateStr);
            }
            lastUpdated.innerHTML = html;

            return this.data;
        } catch (error) {
            console.error('Error loading data:', error);
            return null;
        }
    }

    getStalenessWarning(latestDateStr) {
        // Reports are published with a one-day lag, so the newest report
        // should normally be dated yesterday. Anything older means the
        // county hasn't posted a new PDF.
        const year = parseInt(latestDateStr.substring(0, 4));
        const month = parseInt(latestDateStr.substring(4, 6)) - 1;
        const day = parseInt(latestDateStr.substring(6, 8));
        const latest = new Date(year, month, day);

        const yesterday = new Date();
        yesterday.setDate(yesterday.getDate() - 1);
        yesterday.setHours(0, 0, 0, 0);

        const missingDays = Math.round((yesterday - latest) / (1000 * 60 * 60 * 24));
        if (missingDays <= 0) return '';

        const checkedText = this.lastCheck
            ? `last checked ${new Date(this.lastCheck).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}`
            : 'checked daily';

        return `<span class="staleness-warning">No new report published in ${missingDays} day${missingDays === 1 ? '' : 's'} — the updater is still running (${checkedText}); the county has not posted a new PDF.</span>`;
    }

    renderTrendSummary() {
        const el = document.getElementById('trendSummary');
        if (!el || !this.data) return;

        const total = this.getStatByOffense('Total Crime');
        if (!total) return;

        const weekPct = Number(this.calculatePercentChange(total.seven_day_total, total.prev_seven_day_total));
        let weekText;
        if (total.seven_day_total === total.prev_seven_day_total) {
            weekText = `held steady at ${this.fmt(total.seven_day_total)} incidents`;
        } else {
            const dir = total.seven_day_total > total.prev_seven_day_total ? 'up' : 'down';
            weekText = `was ${dir} ${Math.abs(weekPct)}% from the prior week (${this.fmt(total.seven_day_total)} vs. ${this.fmt(total.prev_seven_day_total)} incidents)`;
        }

        const ytdPct = Number(this.calculatePercentChange(total.ytd_2026, total.ytd_2025));
        const ytdDir = total.ytd_2026 >= total.ytd_2025 ? 'above' : 'below';

        const weekEnding = this.data.report_date
            ? new Date(this.data.report_date + 'T00:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric' })
            : '';

        el.innerHTML = `<strong>Week ending ${weekEnding}:</strong> total crime ${weekText}. Year to date, total crime is running ${Math.abs(ytdPct)}% ${ytdDir} 2025.`;
    }

    renderHistoricalTrendChart() {
        const canvas = document.getElementById('historicalTrendChart');
        if (!canvas || !this.timeseries) return;

        const ctx = canvas.getContext('2d');
        const ts = this.timeseries;

        const labels = ts.dates.map(d => {
            const dt = new Date(d + 'T00:00:00');
            return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        });
        const getSeries = name => (ts.offenses[name] ? ts.offenses[name].seven_day_total : []);

        this.historicalChart = new Chart(ctx, {
            type: 'line',
            data: {
                labels: labels,
                datasets: [{
                    label: 'Total Crime',
                    data: getSeries('Total Crime'),
                    borderColor: COLORS.total,
                    backgroundColor: COLORS.total,
                    tension: 0.2
                }, {
                    label: 'Violent Crime',
                    data: getSeries('Violent Crime Total'),
                    borderColor: COLORS.violent,
                    backgroundColor: COLORS.violent,
                    tension: 0.2
                }, {
                    label: 'Property Crime',
                    data: getSeries('Property Crime Total'),
                    borderColor: COLORS.property,
                    backgroundColor: COLORS.property,
                    tension: 0.2
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { position: 'top' },
                    tooltip: { mode: 'index', intersect: false }
                },
                scales: {
                    y: { beginAtZero: true, border: { display: false } },
                    x: { grid: { display: false }, ticks: { maxTicksLimit: 12 } }
                },
                interaction: { mode: 'nearest', axis: 'x', intersect: false }
            }
        });
    }

    setupReplayControls() {
        const slider = document.getElementById('replaySlider');
        const btn = document.getElementById('replayBtn');
        if (!slider || !btn) return;

        // Chronological order: oldest report first.
        this.replayDates = [...this.availableDates].reverse();
        slider.min = 0;
        slider.max = this.replayDates.length - 1;
        slider.value = this.replayDates.length - 1;

        slider.addEventListener('input', async (e) => {
            this.stopReplay();
            await this.showDate(this.replayDates[Number(e.target.value)]);
        });

        btn.addEventListener('click', () => {
            if (this.replayTimer) {
                this.stopReplay();
            } else {
                this.startReplay();
            }
        });
    }

    startReplay() {
        const btn = document.getElementById('replayBtn');
        const slider = document.getElementById('replaySlider');
        let i = Number(slider.value);
        if (i >= this.replayDates.length - 1) i = 0; // restart from the beginning

        btn.textContent = '⏸ Pause';
        btn.classList.add('playing');

        // Prefetch all reports in the background so playback is smooth.
        for (const d of this.replayDates) {
            if (!this.dataCache[d]) {
                this.fetchFresh(`${this.dataPath}${d}.json`)
                    .then(r => r.ok ? r.json() : null)
                    .then(j => { if (j) this.dataCache[d] = j; })
                    .catch(() => {});
            }
        }

        this.replayTimer = setInterval(async () => {
            slider.value = i;
            await this.showDate(this.replayDates[i]);
            i++;
            if (i >= this.replayDates.length) this.stopReplay();
        }, 500);
    }

    stopReplay() {
        if (this.replayTimer) {
            clearInterval(this.replayTimer);
            this.replayTimer = null;
        }
        const btn = document.getElementById('replayBtn');
        if (btn) {
            btn.textContent = '▶ Replay';
            btn.classList.remove('playing');
        }
    }

    setupEventListeners() {
        document.getElementById('dateSelect').addEventListener('change', async (e) => {
            this.stopReplay();
            await this.showDate(e.target.value);
        });

        document.getElementById('categoryFilter').addEventListener('change', (e) => {
            this.renderTable(e.target.value);
        });
    }

    getStatByOffense(offenseName) {
        return this.data.crime_statistics.find(
            stat => stat.offense_type.toLowerCase() === offenseName.toLowerCase()
        );
    }

    fmt(n) {
        return typeof n === 'number' ? n.toLocaleString('en-US') : n;
    }

    // Unique, numeric offense rows (the county's report repeats a few rows and
    // includes a header row the parser picks up).
    getOffenseRows() {
        const seen = new Set();
        return this.data.crime_statistics.filter(s => {
            if (typeof s.ytd_2026 !== 'number' || seen.has(s.offense_type)) return false;
            seen.add(s.offense_type);
            return true;
        });
    }

    // Pick the categories for the top of the page: total crime and murder
    // always, then the biggest year-to-date changes. Ranking by raw percent
    // change would favor tiny categories (4 vs. 20 is -80%), so each change
    // is weighted by volume: (this year - last year) / sqrt(last year). At the
    // same percent change, a category with more incidents ranks higher. Only
    // one category per family (a parent and its sub-categories) is shown.
    pickTopCategories(count = 6) {
        const rows = this.getOffenseRows();
        const family = name => PARENTS[name] || name;
        const pinned = ['Total Crime', 'Murder'];
        const usedFamilies = new Set(pinned.map(family));

        const ranked = rows
            .filter(s => !TOTAL_ROWS.has(s.offense_type) && !pinned.includes(s.offense_type))
            .filter(s => s.ytd_2025 >= 10 || s.ytd_2026 >= 10)
            .map(s => ({ stat: s, score: Math.abs(s.ytd_2026 - s.ytd_2025) / Math.sqrt(Math.max(s.ytd_2025, 1)) }))
            .sort((a, b) => b.score - a.score);

        const picked = pinned.map(name => rows.find(s => s.offense_type === name)).filter(Boolean);
        for (const { stat } of ranked) {
            if (picked.length >= pinned.length + count) break;
            const fam = family(stat.offense_type);
            if (usedFamilies.has(fam)) continue;
            usedFamilies.add(fam);
            picked.push(stat);
        }
        return picked;
    }

    changeClass(cur, prev) {
        return cur > prev ? 'up' : (cur < prev ? 'down' : 'flat');
    }

    formatPctChange(cur, prev) {
        if (cur === prev) return 'No change';
        if (prev === 0) return `▲ ${this.fmt(cur)} (none last year)`;
        const pct = Math.abs((cur - prev) / prev * 100);
        const digits = pct < 10 ? 1 : 0;
        return `${cur > prev ? '▲' : '▼'} ${pct.toFixed(digits)}%`;
    }

    renderTopNumbers() {
        const grid = document.getElementById('statGrid');
        if (!grid || !this.data) return;

        grid.innerHTML = this.pickTopCategories().map(s => {
            const featured = s.offense_type === 'Total Crime';
            const weekCls = this.changeClass(s.seven_day_total, s.prev_seven_day_total);
            return `
                <div class="stat${featured ? ' featured' : ''}">
                    <div class="stat-label">${s.offense_type}</div>
                    <div class="stat-value">${this.fmt(s.ytd_2026)}</div>
                    <div class="stat-change ${this.changeClass(s.ytd_2026, s.ytd_2025)}">
                        ${this.formatPctChange(s.ytd_2026, s.ytd_2025)}
                        <span class="vs">vs. ${this.fmt(s.ytd_2025)} in 2025</span>
                    </div>
                    <div class="stat-week">
                        Last 7 days: <strong class="${weekCls}">${this.fmt(s.seven_day_total)}</strong>
                        (prev. ${this.fmt(s.prev_seven_day_total)})
                    </div>
                </div>
            `;
        }).join('');
    }

    calculatePercentChange(current, previous) {
        if (previous === 0) return current > 0 ? 100 : 0;
        return ((current - previous) / previous * 100).toFixed(1);
    }

    renderCharts() {
        this.renderYTDOverallChart();
        this.renderYTDHighProfileChart();
        this.renderYTDPropertyChart();
        this.renderSevenDayComparisonChart();
        this.renderDailyBreakdownChart();
    }

    updateCharts() {
        Object.values(this.charts).forEach(chart => chart.destroy());
        this.charts = {};
        this.renderCharts();
    }

    renderYTDOverallChart() {
        const ctx = document.getElementById('ytdOverallChart').getContext('2d');

        const totalCrime = this.getStatByOffense('Total Crime');
        const violentCrime = this.getStatByOffense('Violent Crime Total');
        const propertyCrime = this.getStatByOffense('Property Crime Total');

        const stats = [totalCrime, violentCrime, propertyCrime];

        this.charts.ytdOverall = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: ['Total Crime', 'Violent Crime', 'Property Crime'],
                datasets: [{
                    label: '2026 YTD',
                    data: [totalCrime?.ytd_2026 || 0, violentCrime?.ytd_2026 || 0, propertyCrime?.ytd_2026 || 0],
                    backgroundColor: COLORS.current
                }, {
                    label: '2025 YTD',
                    data: [totalCrime?.ytd_2025 || 0, violentCrime?.ytd_2025 || 0, propertyCrime?.ytd_2025 || 0],
                    backgroundColor: COLORS.previous
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: {
                        position: 'top',
                    },
                    tooltip: {
                        callbacks: {
                            title: function(context) {
                                return context[0].label;
                            },
                            afterLabel: function(context) {
                                const datasetIndex = context.datasetIndex;
                                const index = context.dataIndex;
                                if (datasetIndex === 0) {
                                    const current = context.parsed.y;
                                    const previous = context.chart.data.datasets[1].data[index];
                                    const change = current - previous;
                                    const pct = previous > 0 ? ((change / previous) * 100).toFixed(1) : 0;
                                    const sign = change > 0 ? '+' : '';
                                    return `YTD Change: ${sign}${pct}% (${sign}${change})`;
                                }
                                return '';
                            }
                        }
                    }
                },
                scales: {
                    x: { grid: { display: false } },
                    y: { beginAtZero: true, border: { display: false } }
                }
            }
        });

        // Add percentage labels above 2026 bars
        this.addPercentageLabels(ctx, stats);
    }

    addPercentageLabels(ctx, stats) {
        // Store stats for later use in drawing labels
        ctx.canvas.dataset.stats = JSON.stringify(stats.map(s => ({
            ytd_2026: s?.ytd_2026 || 0,
            ytd_2025: s?.ytd_2025 || 0
        })));
    }

    renderYTDHighProfileChart() {
        const ctx = document.getElementById('ytdHighProfileChart').getContext('2d');

        const offenses = ['Murder', 'Robbery', 'Carjacking', 'Non-Fatal Shooting'];
        const stats = offenses.map(o => this.getStatByOffense(o));

        this.charts.ytdHighProfile = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: offenses,
                datasets: [{
                    label: '2026 YTD',
                    data: stats.map(s => s?.ytd_2026 || 0),
                    backgroundColor: COLORS.current
                }, {
                    label: '2025 YTD',
                    data: stats.map(s => s?.ytd_2025 || 0),
                    backgroundColor: COLORS.previous
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: {
                        position: 'top',
                    },
                    tooltip: {
                        callbacks: {
                            afterLabel: function(context) {
                                const datasetIndex = context.datasetIndex;
                                const index = context.dataIndex;
                                if (datasetIndex === 0) {
                                    const current = context.parsed.y;
                                    const previous = context.chart.data.datasets[1].data[index];
                                    const change = current - previous;
                                    const pct = previous > 0 ? ((change / previous) * 100).toFixed(1) : (current > 0 ? 100 : 0);
                                    const sign = change > 0 ? '+' : '';
                                    return `YTD Change: ${sign}${pct}% (${sign}${change})`;
                                }
                                return '';
                            }
                        }
                    }
                },
                scales: {
                    x: { grid: { display: false } },
                    y: { beginAtZero: true, border: { display: false } }
                }
            }
        });
    }

    renderYTDPropertyChart() {
        const ctx = document.getElementById('ytdPropertyChart').getContext('2d');

        const offenses = ['Burglary', 'Larceny', 'Stolen Vehicle'];
        const stats = offenses.map(o => this.getStatByOffense(o));

        this.charts.ytdProperty = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: offenses,
                datasets: [{
                    label: '2026 YTD',
                    data: stats.map(s => s?.ytd_2026 || 0),
                    backgroundColor: COLORS.current
                }, {
                    label: '2025 YTD',
                    data: stats.map(s => s?.ytd_2025 || 0),
                    backgroundColor: COLORS.previous
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: {
                        position: 'top',
                    },
                    tooltip: {
                        callbacks: {
                            afterLabel: function(context) {
                                const datasetIndex = context.datasetIndex;
                                const index = context.dataIndex;
                                if (datasetIndex === 0) {
                                    const current = context.parsed.y;
                                    const previous = context.chart.data.datasets[1].data[index];
                                    const change = current - previous;
                                    const pct = previous > 0 ? ((change / previous) * 100).toFixed(1) : (current > 0 ? 100 : 0);
                                    const sign = change > 0 ? '+' : '';
                                    return `YTD Change: ${sign}${pct}% (${sign}${change})`;
                                }
                                return '';
                            }
                        }
                    }
                },
                scales: {
                    x: { grid: { display: false } },
                    y: { beginAtZero: true, border: { display: false } }
                }
            }
        });
    }

    renderSevenDayComparisonChart() {
        const ctx = document.getElementById('sevenDayComparisonChart').getContext('2d');

        const violentCrime = this.getStatByOffense('Violent Crime Total');
        const propertyCrime = this.getStatByOffense('Property Crime Total');

        this.charts.sevenDay = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: ['Violent Crime', 'Property Crime'],
                datasets: [{
                    label: 'Last 7 Days',
                    data: [violentCrime?.seven_day_total || 0, propertyCrime?.seven_day_total || 0],
                    backgroundColor: COLORS.current
                }, {
                    label: 'Previous 7 Days',
                    data: [violentCrime?.prev_seven_day_total || 0, propertyCrime?.prev_seven_day_total || 0],
                    backgroundColor: COLORS.previous
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: {
                        position: 'top',
                    },
                    tooltip: {
                        callbacks: {
                            afterLabel: function(context) {
                                const datasetIndex = context.datasetIndex;
                                const index = context.dataIndex;
                                if (datasetIndex === 0) {
                                    const current = context.parsed.y;
                                    const previous = context.chart.data.datasets[1].data[index];
                                    const change = current - previous;
                                    return `Change: ${change > 0 ? '+' : ''}${change}`;
                                }
                                return '';
                            }
                        }
                    }
                },
                scales: {
                    x: { grid: { display: false } },
                    y: { beginAtZero: true, border: { display: false } }
                }
            }
        });
    }

    renderDailyBreakdownChart() {
        const ctx = document.getElementById('dailyBreakdownChart').getContext('2d');

        const totalCrime = this.getStatByOffense('Total Crime');
        const violentCrime = this.getStatByOffense('Violent Crime Total');
        const propertyCrime = this.getStatByOffense('Property Crime Total');

        if (!totalCrime) return;

        // Extract daily data from the last 7 days
        const dailyFields = Object.keys(totalCrime).filter(key => key.match(/^\d{4}-\d{2}-\d{2}$/));
        const labels = dailyFields.map(date => {
            const d = new Date(date + 'T00:00:00');
            return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        });

        const totalData = dailyFields.map(field => totalCrime[field]);
        const violentData = dailyFields.map(field => violentCrime[field]);
        const propertyData = dailyFields.map(field => propertyCrime[field]);

        this.charts.dailyBreakdown = new Chart(ctx, {
            type: 'line',
            data: {
                labels: labels,
                datasets: [{
                    label: 'Total Crime',
                    data: totalData,
                    borderColor: COLORS.total,
                    backgroundColor: COLORS.total,
                    tension: 0.2,
                    pointRadius: 4,
                    pointBorderColor: '#fff',
                    pointBorderWidth: 2
                }, {
                    label: 'Violent Crime',
                    data: violentData,
                    borderColor: COLORS.violent,
                    backgroundColor: COLORS.violent,
                    tension: 0.2,
                    pointRadius: 4,
                    pointBorderColor: '#fff',
                    pointBorderWidth: 2
                }, {
                    label: 'Property Crime',
                    data: propertyData,
                    borderColor: COLORS.property,
                    backgroundColor: COLORS.property,
                    tension: 0.2,
                    pointRadius: 4,
                    pointBorderColor: '#fff',
                    pointBorderWidth: 2
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: {
                        position: 'top',
                    },
                    tooltip: {
                        mode: 'index',
                        intersect: false,
                    }
                },
                scales: {
                    x: { grid: { display: false } },
                    y: { beginAtZero: true, border: { display: false } }
                },
                interaction: {
                    mode: 'nearest',
                    axis: 'x',
                    intersect: false
                }
            }
        });
    }

    renderTable(category) {
        if (!this.data) return;

        const tbody = document.getElementById('crimeTableBody');
        const stats = this.filterStatsByCategory(category);

        tbody.innerHTML = stats.map(stat => {
            // Skip the header row
            if (typeof stat.seven_day_total === 'string') return '';

            const ytdChange = stat.ytd_2026 - stat.ytd_2025;
            const weekChange = stat.seven_day_total - stat.prev_seven_day_total;
            const ytdPct = this.calculatePercentChange(stat.ytd_2026, stat.ytd_2025);

            const rowClass = TOTAL_ROWS.has(stat.offense_type) ? 'total-row'
                : (PARENTS[stat.offense_type] ? 'subcategory' : '');
            return `
                <tr class="${rowClass}">
                    <td class="offense-name">${stat.offense_type}</td>
                    <td class="num-cell">${this.fmt(stat.seven_day_total)}</td>
                    <td class="num-cell">${this.fmt(stat.prev_seven_day_total)}</td>
                    <td class="num-cell">${this.formatTableChange(weekChange)}</td>
                    <td class="num-cell"><strong>${this.fmt(stat.ytd_2026)}</strong></td>
                    <td class="num-cell">${this.fmt(stat.ytd_2025)}</td>
                    <td class="num-cell">${this.formatTableChangeWithPercent(ytdChange, ytdPct)}</td>
                </tr>
            `;
        }).join('');
    }

    formatTableChange(value) {
        if (value === 0) {
            return '<span class="flat">0</span>';
        } else if (value < 0) {
            return `<span class="down">${this.fmt(value)}</span>`;
        } else {
            return `<span class="up">+${this.fmt(value)}</span>`;
        }
    }

    formatTableChangeWithPercent(value, pct) {
        if (value === 0) {
            return '<span class="flat">0%</span>';
        } else if (value < 0) {
            return `<span class="down">${pct}%</span> <span class="flat">(${this.fmt(value)})</span>`;
        } else {
            return `<span class="up">+${pct}%</span> <span class="flat">(+${this.fmt(value)})</span>`;
        }
    }

    filterStatsByCategory(category) {
        if (!this.data) return [];

        const highProfileOffenses = [
            'Murder', 'Robbery', 'Carjacking', 'Non-Fatal Shooting',
            'Assault', 'Sex Offense', 'Rape'
        ];

        const violentOffenses = [
            'Murder', 'Sex Offense', 'Rape', 'Fondling', 'Robbery',
            'Commercial Robbery', 'Residential Robbery', 'Citizen Robbery',
            'Carjacking', 'Assault', 'Non-Fatal Shooting',
            'Assault (Other Weapon)', 'Assault (No Weapon)',
            'Violent Crime Total'
        ];

        const propertyOffenses = [
            'Burglary', 'Commercial Burglary', 'Residential Burglary',
            'Other Burglary', 'Larceny', 'Theft from Auto', 'Other Theft',
            'Stolen Vehicle', 'Property Crime Total'
        ];

        return this.getOffenseRows().filter(stat => {

            switch (category) {
                case 'violent':
                    return violentOffenses.includes(stat.offense_type);
                case 'property':
                    return propertyOffenses.includes(stat.offense_type);
                case 'high-profile':
                    return highProfileOffenses.includes(stat.offense_type);
                case 'all':
                default:
                    return true;
            }
        });
    }
}

// Initialize dashboard when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
    new CrimeDashboard();
});
