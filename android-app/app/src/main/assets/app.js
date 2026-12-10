// Global State
let fundsData = [];
let uniqueAMCs = [];
let portfolioItems = [];
let chartInstance = null;
let portfolioChartInstance = null;
let calcChartInstance = null;
let inflationFilterActive = false;
let inflationThreshold = 10.0;
let investmentEntries = [];
let navArchive = {};
let psxIndexData = null; // KSE-100 history used for market entry context
let marketEntryAnalysis = null;
let livePsxState = { status: 'idle', asOf: '', error: '' };
let latestMufapSource = 'offline';
let latestMufapDate = '';

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Initialize App
document.addEventListener('DOMContentLoaded', () => {
    loadData();
    setupTabNavigation();
    setupGuideNavigation();
    setupEventHandlers();
    setInterval(fetchLivePsxIntraday, 60000);
});

// URLs configuration for Offline-first Fetch
const IS_LOCAL = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
const REMOTE_BASE = 'https://sshah66444.github.io/mutual-funds-tracker';
const DATA_PATHS = {
    mufap: '/data/mufap_data.json',
    psx: '/data/psx_index.json',
    movers: '/data/psx_performers.json',
    archive: '/data/nav_archive.json'
};

function validateRemoteData(value, path = 'root') {
    if (typeof value === 'string') {
        if (value.includes('<') || value.includes('>')) {
            throw new Error(`Unsafe markup rejected in downloaded data at ${path}`);
        }
        return value;
    }
    if (Array.isArray(value)) {
        return value.map((item, index) => validateRemoteData(item, `${path}[${index}]`));
    }
    if (value !== null && typeof value === 'object') {
        const clean = Object.create(null);
        for (const [key, item] of Object.entries(value)) {
            if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
                throw new Error(`Unsafe key rejected in downloaded data at ${path}`);
            }
            clean[key] = validateRemoteData(item, `${path}.${key}`);
        }
        return clean;
    }
    if (value === null || typeof value === 'number' || typeof value === 'boolean') {
        return value;
    }
    throw new Error(`Unsupported downloaded data type at ${path}`);
}

async function safeJson(response) {
    return validateRemoteData(await response.json());
}

function getUrl(pathKey) {
    const path = DATA_PATHS[pathKey];
    const base = IS_LOCAL ? `.${path}` : `${REMOTE_BASE}${path}`;
    return `${base}?_cb=${Date.now()}`;
}

// Caching helpers
function saveToCache(key, data) {
    try {
        localStorage.setItem(`cache_${key}`, JSON.stringify(data));
        localStorage.setItem(`cache_${key}_time`, Date.now().toString());
    } catch (e) {
        console.warn("localStorage saving failed:", e);
    }
}

function loadFromCache(key, maxAgeMs = 7200000) {
    try {
        const savedTime = localStorage.getItem(`cache_${key}_time`);
        if (savedTime && (Date.now() - parseInt(savedTime, 10)) > maxAgeMs) {
            return null;
        }
        const data = localStorage.getItem(`cache_${key}`);
        return data ? JSON.parse(data) : null;
    } catch (e) {
        return null;
    }
}

// Manual refresh helper for mobile/desktop
function refreshAllData() {
    const label = document.getElementById('data-feed-label');
    if (label) label.textContent = 'Refreshing...';
    loadData();
}

function setDataFeedStatus(source, latestDate) {
    if (source) latestMufapSource = source;
    if (latestDate !== undefined) latestMufapDate = latestDate;
    const badge = document.getElementById('data-feed-badge');
    const label = document.getElementById('data-feed-label');
    if (!badge || !label) return;
    if (livePsxState.status === 'live' && livePsxState.asOf) {
        label.textContent = `PSX Live · ${livePsxState.asOf} ↻`;
        badge.style.opacity = '1';
        badge.title = latestMufapDate
            ? `Live PSX intraday (${livePsxState.asOf}) | Last official MUFAP close: ${latestMufapDate}. Tap to refresh.`
            : 'Tap to refresh data';
        return;
    }
    const effectiveSource = source || latestMufapSource;
    const effectiveDate = latestDate !== undefined ? latestDate : latestMufapDate;
    if (effectiveSource === 'live') {
        label.textContent = effectiveDate ? `Live Feed · ${effectiveDate} ↻` : 'Live Data Feed ↻';
        badge.style.opacity = '1';
    } else {
        label.textContent = effectiveDate ? `Offline Snapshot · ${effectiveDate} ↻` : 'Offline Snapshot ↻';
        badge.style.opacity = '0.85';
    }
    badge.title = 'Tap to refresh data';
}

// Load JSON Data with Offline-First & Cache Strategy
async function loadData() {
    const livePsxPromise = fetchLivePsxIntraday();
    try {
        let mufapLoaded = false;
        let dataSource = 'offline';
        
        // 1. Try to load from online fetch
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 25000); // 25s timeout for mobile networks
            const mufapUrl = getUrl('mufap');
            console.log("Fetching MUFAP data from:", mufapUrl);
            
            const response = await fetch(mufapUrl, { signal: controller.signal, cache: 'no-store' });
            clearTimeout(timeoutId);
            
            if (response.ok) {
                const fetched = await safeJson(response);
                if (Array.isArray(fetched) && fetched.length >= 400) {
                    fundsData = fetched;
                    saveToCache('mufap', fundsData);
                    mufapLoaded = true;
                    dataSource = 'live';
                    console.log("MUFAP data loaded from online fetch:", fundsData.length, "funds");
                }
            }
        } catch (err) {
            console.warn("Failed to fetch MUFAP online, falling back to cache:", err);
        }
        
        // 2. Load from localStorage cache if online fails
        if (!mufapLoaded) {
            const cached = loadFromCache('mufap');
            if (Array.isArray(cached) && cached.length >= 400) {
                fundsData = cached;
                mufapLoaded = true;
                console.log("MUFAP data loaded from local storage cache:", fundsData.length, "funds");
            }
        }
        
        // 3. Load from packaged static assets (first run fallback)
        if (!mufapLoaded) {
            try {
                console.log("Fallback: loading packaged static assets...");
                const response = await fetch('./data/mufap_data.json');
                if (response.ok) {
                    fundsData = await safeJson(response);
                    saveToCache('mufap', fundsData);
                    mufapLoaded = true;
                    console.log("MUFAP data loaded from static asset fallback");
                }
            } catch (fallbackErr) {
                console.error("Static asset fallback failed:", fallbackErr);
            }
        }
        
        if (!mufapLoaded) {
            alert("Unable to load mutual fund data. Please check your internet connection.");
            return;
        }

    // Load PSX Index Details
    let psxData = null;
    try {
        const response = await fetch(getUrl('psx'));
        if (response.ok) {
            psxData = await safeJson(response);
            saveToCache('psx', psxData);
        }
    } catch (e) {
        psxData = loadFromCache('psx');
    }
    if (psxData) {
        if (livePsxState.status === 'live' && psxIndexData && psxIndexData.price) {
            psxIndexData = Object.assign({}, psxData, psxIndexData, {
                history: psxData.history || psxIndexData.history,
                kmi30: psxIndexData.kmi30 || psxData.kmi30
            });
        } else {
            psxIndexData = psxData;
        }
        updateKSE100Card(psxIndexData);
    } else {
        try {
            const fallback = await fetch('./data/psx_index.json');
            if (fallback.ok) {
                const fallbackPsx = await fallback.json();
                if (livePsxState.status === 'live' && psxIndexData && psxIndexData.price) {
                    psxIndexData = Object.assign({}, fallbackPsx, psxIndexData, {
                        history: fallbackPsx.history || psxIndexData.history,
                        kmi30: psxIndexData.kmi30 || fallbackPsx.kmi30
                    });
                } else {
                    psxIndexData = fallbackPsx;
                }
                updateKSE100Card(psxIndexData);
            }
        } catch(e) {}
    }

    // Load PSX Movers/Performers
    let moversData = null;
    try {
        const response = await fetch(getUrl('movers'));
        if (response.ok) {
            moversData = await safeJson(response);
            saveToCache('movers', moversData);
        }
    } catch (e) {
        moversData = loadFromCache('movers');
    }
    if (moversData) {
        renderPSXMovers(moversData);
    } else {
        try {
            const fallback = await fetch('./data/psx_performers.json');
            if (fallback.ok) {
                const fd = await fallback.json();
                renderPSXMovers(fd);
            }
        } catch(e) {}
    }

    // Load NAV Archive
    let archiveData = null;
    try {
        const response = await fetch(getUrl('archive'));
        if (response.ok) {
            archiveData = await safeJson(response);
            saveToCache('archive', archiveData);
        }
    } catch (e) {
        archiveData = loadFromCache('archive');
    }
    if (archiveData) {
        navArchive = archiveData;
    } else {
        try {
            const fallback = await fetch('./data/nav_archive.json');
            if (fallback.ok) {
                navArchive = await fallback.json();
            }
        } catch(e) {}
    }

    // Extract unique AMCs
    const amcs = [...new Set(fundsData.map(f => f.amc))].filter(amc => amc && amc !== 'Unknown').sort();
    uniqueAMCs = amcs;
        
        // Populate DOM components
        updateGlobalStats();
        populateAMCDropdown();
        populateSelectors();
        renderOverviewHighlights();
        renderDirectoryTable();
        
        // Trigger initial calculator draw
        calculateGrowth();

        // Load saved investment entries from localStorage
        loadInvestmentsFromStorage();

        // Update Live vs Offline feed badge
        const latestDateEl = document.getElementById('data-update-date');
        setDataFeedStatus(dataSource, latestDateEl ? latestDateEl.textContent.trim() : '');
        renderImpliedNavCards();
        await livePsxPromise;
        renderImpliedNavCards();
        setDataFeedStatus(latestMufapSource, latestMufapDate);
        
    } catch (error) {
        console.error("Error loading data:", error);
        document.getElementById('data-update-date').innerText = "Error loading data";
    }
}

// Setup navigation between sidebar tabs
function setupTabNavigation() {
    const navItems = document.querySelectorAll('.nav-item');
    const tabPanes = document.querySelectorAll('.tab-pane');
    const dropdownItems = document.querySelectorAll('.dropdown-item');
    const moreBtn = document.getElementById('btn-more-menu');
    const dropdownMenu = document.getElementById('mobile-more-dropdown');

    // Central function to switch tabs and manage active states
    window.switchTab = function(tabId) {
        // 1. Switch active class on main nav items
        navItems.forEach(n => {
            if (n.getAttribute('data-tab') === tabId) {
                n.classList.add('active');
            } else {
                n.classList.remove('active');
            }
        });

        // 2. Manage "More" button active state on mobile (highlight if current tab is in dropdown-only section)
        if (moreBtn) {
            const bottomTabIds = ['overview', 'directory', 'portfolio'];
            if (!bottomTabIds.includes(tabId)) {
                moreBtn.classList.add('active');
            } else {
                moreBtn.classList.remove('active');
            }
        }

        // 3. Switch active class on dropdown items
        dropdownItems.forEach(d => {
            if (d.getAttribute('data-tab') === tabId) {
                d.classList.add('active');
            } else {
                d.classList.remove('active');
            }
        });

        // 4. Switch tab panes
        tabPanes.forEach(pane => {
            if (pane.id === `tab-${tabId}`) {
                pane.classList.add('active');
            } else {
                pane.classList.remove('active');
            }
        });

        // 5. Trigger chart update if switching to portfolio
        if (tabId === 'portfolio' && portfolioItems.length > 0) {
            updatePortfolioChart();
        }
    };

    // Standard sidebar buttons click listener
    navItems.forEach(item => {
        item.addEventListener('click', () => {
            const targetTab = item.getAttribute('data-tab');
            if (targetTab) {
                window.switchTab(targetTab);
                if (dropdownMenu) dropdownMenu.style.display = 'none';
            }
        });
    });

    // Mobile "More" menu button toggle listener
    if (moreBtn && dropdownMenu) {
        moreBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const isVisible = dropdownMenu.style.display === 'flex';
            dropdownMenu.style.display = isVisible ? 'none' : 'flex';
        });
    }

    // Dropdown list items click listener
    dropdownItems.forEach(item => {
        item.addEventListener('click', (e) => {
            e.stopPropagation();
            const targetTab = item.getAttribute('data-tab');
            if (targetTab) {
                window.switchTab(targetTab);
            }
            if (dropdownMenu) dropdownMenu.style.display = 'none';
        });
    });

    // Click outside to close the dropdown menu
    document.addEventListener('click', () => {
        if (dropdownMenu && dropdownMenu.style.display === 'flex') {
            dropdownMenu.style.display = 'none';
        }
    });
}


// Setup navigation inside the Investor Guide
function setupGuideNavigation() {
    const guideNavItems = document.querySelectorAll('.guide-nav-item');
    const guideSections = document.querySelectorAll('.guide-section');
    
    guideNavItems.forEach(item => {
        item.addEventListener('click', () => {
            const targetSec = item.getAttribute('data-guide-section');
            
            guideNavItems.forEach(n => n.classList.remove('active'));
            guideSections.forEach(s => s.classList.remove('active'));
            
            item.classList.add('active');
            document.getElementById(`guide-sec-${targetSec}`).classList.add('active');
        });
    });
}

// Setup Event Handlers
function setupEventHandlers() {
    // Directory Filters
    document.getElementById('filter-amc').addEventListener('change', renderDirectoryTable);
    document.getElementById('filter-category').addEventListener('change', renderDirectoryTable);
    document.getElementById('filter-risk').addEventListener('change', renderDirectoryTable);
    document.getElementById('filter-shariah').addEventListener('change', renderDirectoryTable);
    document.getElementById('global-search').addEventListener('input', renderDirectoryTable);
    document.getElementById('sort-select').addEventListener('change', renderDirectoryTable);
    
    document.getElementById('btn-reset-filters').addEventListener('click', () => {
        document.getElementById('filter-amc').value = 'all';
        document.getElementById('filter-category').value = 'all';
        document.getElementById('filter-risk').value = 'all';
        document.getElementById('filter-shariah').checked = false;
        document.getElementById('global-search').value = '';
        document.getElementById('sort-select').value = 'score_desc';
        renderDirectoryTable();
    });

    // Comparison select triggers
    document.getElementById('compare-select-1').addEventListener('change', updateComparisonWorkspace);
    document.getElementById('compare-select-2').addEventListener('change', updateComparisonWorkspace);
    document.getElementById('compare-select-3').addEventListener('change', updateComparisonWorkspace);

    // Portfolio Add Fund Trigger
    document.getElementById('btn-add-to-portfolio').addEventListener('click', addFundToPortfolio);
    document.getElementById('portfolio-sim-amount').addEventListener('input', updatePortfolioAnalytics);

    // Growth Calculator triggers
    document.getElementById('calc-fund').addEventListener('change', prefillExpectedReturn);
    document.getElementById('calc-years').addEventListener('input', (e) => {
        document.getElementById('calc-years-display').innerText = e.target.value;
        calculateGrowth();
    });
    document.getElementById('btn-run-calc').addEventListener('click', calculateGrowth);

    // Modal Close handlers
    document.getElementById('btn-close-modal').addEventListener('click', () => {
        const modal = document.getElementById('fund-details-modal');
        modal.style.display = 'none';
        modal.setAttribute('aria-hidden', 'true');
    });
    window.addEventListener('click', (e) => {
        const modal = document.getElementById('fund-details-modal');
        if (e.target === modal) {
            modal.style.display = 'none';
            modal.setAttribute('aria-hidden', 'true');
        }
    });

    // Inflation filter toggle
    const inflationBtn = document.getElementById('btn-inflation-filter');
    const inflationInput = document.getElementById('inflation-threshold');
    if (inflationBtn) {
        inflationBtn.addEventListener('click', () => {
            inflationFilterActive = !inflationFilterActive;
            inflationBtn.classList.toggle('active', inflationFilterActive);
            renderDirectoryTable();
        });
    }
    if (inflationInput) {
        inflationInput.addEventListener('input', () => {
            inflationThreshold = parseFloat(inflationInput.value) || 10;
            const lbl = document.getElementById('inflation-label');
            if (lbl) lbl.textContent = `(>${inflationThreshold}%)`;
            if (inflationFilterActive) renderDirectoryTable();
        });
    }

    // My Investments button
    const addInvBtn = document.getElementById('btn-add-investment');
    if (addInvBtn) addInvBtn.addEventListener('click', addInvestmentEntry);

    // Staged investment planner
    ['planner-total', 'planner-tranches', 'planner-horizon', 'planner-category'].forEach(id => {
        const control = document.getElementById(id);
        if (control) control.addEventListener('input', updateTranchePlanner);
        if (control) control.addEventListener('change', updateTranchePlanner);
    });
    updateTranchePlanner();
}

// Parse value helper for maths
function parseFloatReturn(str) {
    if (!str || str === 'N/A') return null;
    let cleaned = str.replace(/%|,/g, '').trim();
    if (cleaned.startsWith('(') && cleaned.endsWith(')')) {
        cleaned = '-' + cleaned.slice(1, -1);
    }
    const val = parseFloat(cleaned);
    return isNaN(val) ? null : val;
}

// Helper to calculate daily NAV change in absolute Rupees and percentage
function getDailyChangeDetails(fund) {
    const r1d = parseFloatReturn(fund.returns['1d']);
    const nav = parseFloat(String(fund.nav).replace(/,/g, ''));
    if (r1d === null || isNaN(nav)) {
        return { percent: 0, rawPercent: 0, rupee: 0, display: 'N/A', isAnnualized: false, sign: '' };
    }
    
    const isAnnualized = fund.category.toLowerCase().includes('annualized');
    let absPercent = 0;
    
    if (isAnnualized) {
        absPercent = r1d / 365;
    } else {
        absPercent = r1d;
    }
    
    // yesterday_nav = nav / (1 + absPercent / 100)
    // rupee_change = nav - yesterday_nav
    const yesterdayNav = nav / (1 + absPercent / 100);
    const rupeeChange = nav - yesterdayNav;
    
    const sign = rupeeChange > 0 ? '+' : '';
    let displayHtml = '';
    if (isAnnualized) {
        displayHtml = `${sign}Rs. ${Math.abs(rupeeChange).toFixed(4)} (${sign}${absPercent.toFixed(3)}% today / ${r1d.toFixed(1)}% p.a.)`;
    } else {
        displayHtml = `${sign}Rs. ${Math.abs(rupeeChange).toFixed(2)} (${sign}${r1d.toFixed(2)}%)`;
    }
    
    return {
        percent: absPercent,
        rawPercent: r1d,
        rupee: rupeeChange,
        sign: sign,
        display: displayHtml,
        isAnnualized: isAnnualized
    };
}

// Update Global counts and dates
function updateGlobalStats() {
    const totalFunds = fundsData.length;
    const shariahFunds = fundsData.filter(f => f.is_shariah).length;
    
    document.getElementById('total-funds-count').innerText = totalFunds.toLocaleString();
    document.getElementById('islamic-funds-count').innerText = shariahFunds.toLocaleString();
    document.getElementById('amc-count').innerText = uniqueAMCs.length;

    // Use the dominant (most common) validity_date across funds rather than just index 0
    if (fundsData.length > 0) {
        const counts = {};
        let bestDate = fundsData[0].validity_date;
        let bestCount = 0;
        fundsData.forEach(f => {
            const d = f.validity_date;
            if (!d || d === 'N/A') return;
            counts[d] = (counts[d] || 0) + 1;
            if (counts[d] > bestCount) {
                bestCount = counts[d];
                bestDate = d;
            }
        });
        document.getElementById('data-update-date').innerText = bestDate;
    }

    // Average money market yield
    const mmFunds = fundsData.filter(f => f.category.toLowerCase().includes('money market') && parseFloatReturn(f.returns.ytd) !== null);
    if (mmFunds.length > 0) {
        const avg = mmFunds.reduce((sum, f) => sum + parseFloatReturn(f.returns.ytd), 0) / mmFunds.length;
        document.getElementById('low-risk-avg-return').innerText = avg.toFixed(2) + '%';
    }
}

// Populate dropdown filters
function populateAMCDropdown() {
    const select = document.getElementById('filter-amc');
    uniqueAMCs.forEach(amc => {
        const option = document.createElement('option');
        option.value = amc;
        option.textContent = amc;
        select.appendChild(option);
    });
}

// Populate selectors in Portfolio and Comparison tabs
function populateSelectors() {
    const compare1 = document.getElementById('compare-select-1');
    const compare2 = document.getElementById('compare-select-2');
    const compare3 = document.getElementById('compare-select-3');
    const portfolioSelect = document.getElementById('portfolio-fund-select');
    const calcSelect = document.getElementById('calc-fund');
    
    // Sort funds by name for selection list
    const sortedFunds = [...fundsData].sort((a, b) => a.fund_name.localeCompare(b.fund_name));

    sortedFunds.forEach(fund => {
        const nameText = `${fund.fund_name} (NAV: Rs. ${fund.nav})`;
        
        // Compare select lists
        const opt1 = new Option(nameText, fund.fund_name);
        const opt2 = new Option(nameText, fund.fund_name);
        const opt3 = new Option(nameText, fund.fund_name);
        compare1.add(opt1);
        compare2.add(opt2);
        compare3.add(opt3);

        // Portfolio allocator dropdown
        portfolioSelect.add(new Option(fund.fund_name, fund.fund_name));

        // My Investments dropdown
        const invSel = document.getElementById('inv-fund-select');
        if (invSel) invSel.add(new Option(fund.fund_name, fund.fund_name));

        // Growth Calculator select list
        calcSelect.add(new Option(nameText, fund.fund_name));
    });
    
    // Prefill calculator select with first element
    if (sortedFunds.length > 0) {
        prefillExpectedReturn();
    }
}

// Give every fund surface the same reliable mouse, touch, and keyboard behaviour.
function attachFundDetailsTrigger(element, fundName) {
    if (!element || !fundName) return;

    element.setAttribute('data-fund-name', fundName);
    const isTableRow = element.tagName === 'TR';
    if (!isTableRow) {
        element.setAttribute('role', 'button');
        element.setAttribute('tabindex', '0');
    }

    const openDetails = () => {
        if (typeof window.showFundDetails === 'function') {
            window.showFundDetails(fundName);
        }
    };

    element.addEventListener('click', (event) => {
        if (event.target && event.target.closest && event.target.closest('[data-fund-action]')) return;
        openDetails();
    });
    element.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            openDetails();
        }
    });
}

// Highlights panel on overview
function renderOverviewHighlights() {
    const getTopFunds = (keywordCategory, elementId) => {
        const listEl = document.getElementById(elementId);
        listEl.innerHTML = '';
        
        // Filter by keyword and ensure positive numeric return
        const funds = fundsData.filter(f => {
            const cat = f.category.toLowerCase();
            const name = f.fund_name.toLowerCase();
            return cat.includes(keywordCategory) && parseFloatReturn(f.returns.ytd) !== null && f.major_category !== 'Pension';
        });

        // Sort by YTD return descending
        funds.sort((a, b) => parseFloatReturn(b.returns.ytd) - parseFloatReturn(a.returns.ytd));

        // Display top 3
        funds.slice(0, 3).forEach((f, idx) => {
            const card = document.createElement('div');
            card.className = 'mini-fund-card';
            attachFundDetailsTrigger(card, f.fund_name);

            const ytd = parseFloatReturn(f.returns.ytd);
            
            card.innerHTML = `
                <div class="m-fund-info">
                    <div class="m-fund-name">${f.fund_name}</div>
                    <div class="m-fund-meta">
                        <span>${f.amc.replace(' Limited', '').replace(' Company', '')} • Rs. ${parseFloat(f.nav).toFixed(2)}</span>
                        ${f.is_shariah ? '<span class="shariah-badge"><i class="fa-solid fa-mosque"></i> Islamic</span>' : ''}
                    </div>
                </div>
                <div class="m-fund-yield">
                    <div class="m-yield-val ${ytd < 0 ? 'negative' : ''}">${ytd.toFixed(2)}%</div>
                    <div class="m-yield-label">YTD Return</div>
                </div>
            `;
            listEl.appendChild(card);
        });
    };

    getTopFunds('equity', 'top-equity-list');
    getTopFunds('income', 'top-income-list');
    getTopFunds('money market', 'top-mm-list');
    renderMFMovers();
}

function renderMFMovers() {
    // Collect all funds with a valid 1-day return
    const withReturn = fundsData
        .filter(f => f.major_category !== 'Pension')
        .map(f => {
            const details = getDailyChangeDetails(f);
            return { fund: f, details: details };
        })
        .filter(x => x.details.percent !== 0 || x.details.rupee !== 0);

    // Sort descending for gainers, ascending for losers based on absolute daily percentage (details.percent)
    const sorted = [...withReturn].sort((a, b) => b.details.percent - a.details.percent);
    
    // Filters positive/negative/flat changes
    const gainers = sorted.filter(x => x.details.percent > 0.0001).slice(0, 5);
    const losers  = sorted.filter(x => x.details.percent < -0.0001).slice(-5).reverse();
    const flat    = withReturn.filter(x => Math.abs(x.details.percent) <= 0.0001).slice(0, 5);

    const buildCard = (item) => {
        const f = item.fund;
        const details = item.details;
        
        const card = document.createElement('div');
        card.className = 'mini-fund-card';
        attachFundDetailsTrigger(card, f.fund_name);
        
        const cls = details.rupee > 0 ? '' : (details.rupee < 0 ? 'negative' : '');
        
        // Build display yield string: if annualized, show annualized rate p.a. + daily Rupee change
        let yieldHtml = '';
        if (details.isAnnualized) {
            yieldHtml = `<div class="m-yield-val ${cls}" style="font-size: 1.05rem; text-align: right; line-height: 1.2;">
                ${details.sign}${details.rawPercent.toFixed(1)}% <span style="font-size: 0.75rem; font-weight: 500;">p.a.</span>
                <span class="annualized-sub-label" style="display: block; font-size: 0.65rem; color: var(--text-muted); font-weight: 500; margin-top: 2px;">
                    ${details.sign}Rs. ${Math.abs(details.rupee).toFixed(3)}
                </span>
            </div>`;
        } else {
            yieldHtml = `<div class="m-yield-val ${cls}" style="font-size: 1.05rem; text-align: right; line-height: 1.2;">
                ${details.sign}${details.rawPercent.toFixed(2)}%
                <span style="display: block; font-size: 0.65rem; color: var(--text-muted); font-weight: 500; margin-top: 2px;">
                    ${details.sign}Rs. ${Math.abs(details.rupee).toFixed(2)}
                </span>
            </div>`;
        }
        
        card.innerHTML = `
            <div class="m-fund-info">
                <div class="m-fund-name">${f.fund_name}</div>
                <div class="m-fund-meta">
                    <span>${f.amc.replace(' Limited','').replace(' Company','')} • Rs. ${parseFloat(f.nav).toFixed(2)}</span>
                    ${f.is_shariah ? '<span class="shariah-badge"><i class="fa-solid fa-mosque"></i> Islamic</span>' : ''}
                </div>
            </div>
            <div class="m-fund-yield" style="display: flex; flex-direction: column; align-items: flex-end; justify-content: center;">
                ${yieldHtml}
                <div class="m-yield-label" style="margin-top: 2px;">Today</div>
            </div>`;
        return card;
    };

    const gainEl = document.getElementById('mf-gainers-list');
    const loseEl = document.getElementById('mf-losers-list');
    const flatEl = document.getElementById('mf-flat-list');
    if (!gainEl) return;

    gainEl.innerHTML = '';
    loseEl.innerHTML = '';
    flatEl.innerHTML = '';

    if (gainers.length === 0) {
        gainEl.innerHTML = '<p style="color:var(--text-muted); font-size:0.8rem; padding:10px 0; font-style:italic;">No funds with positive 1-day return today.</p>';
    } else {
        gainers.forEach(x => gainEl.appendChild(buildCard(x)));
    }

    if (losers.length === 0) {
        loseEl.innerHTML = '<p style="color:var(--text-muted); font-size:0.8rem; padding:10px 0; font-style:italic;">No funds with negative 1-day return today.</p>';
    } else {
        losers.forEach(x => loseEl.appendChild(buildCard(x)));
    }

    if (flat.length === 0) {
        flatEl.innerHTML = '<p style="color:var(--text-muted); font-size:0.8rem; padding:10px 0; font-style:italic;">No unchanged funds (or 1-day data not yet available).</p>';
    } else {
        flat.forEach(x => flatEl.appendChild(buildCard(x)));
    }
}

// Render Directory Table Grid
function renderDirectoryTable() {
    const amcFilter = document.getElementById('filter-amc').value;
    const catFilter = document.getElementById('filter-category').value;
    const riskFilter = document.getElementById('filter-risk').value;
    const shariahFilter = document.getElementById('filter-shariah').checked;
    const searchQuery = document.getElementById('global-search').value.toLowerCase().trim();
    const sortVal = document.getElementById('sort-select').value;
    
    const tbody = document.getElementById('directory-tbody');
    tbody.innerHTML = '';

    // Filter Logic
    let filtered = fundsData.filter(fund => {
        // AMC
        if (amcFilter !== 'all' && fund.amc !== amcFilter) return false;
        
        // Category grouping
        if (catFilter !== 'all') {
            if (fund.major_category !== catFilter) return false;
        }

        // Risk Level
        if (riskFilter !== 'all' && fund.risk_level !== riskFilter) return false;

        // Shariah
        if (shariahFilter && !fund.is_shariah) return false;

        // Beat Inflation filter
        if (inflationFilterActive) {
            const r = parseFloatReturn(fund.returns['365d']);
            if (r === null || r <= inflationThreshold) return false;
        }

        // Search Query (supporting hyphen normalization like Al-Ameen vs Al Ameen, and abbreviations like ASSF)
        if (searchQuery) {
            const rawQuery = searchQuery.toLowerCase();
            const normQuery = rawQuery.replace(/-/g, ' ').replace(/\s+/g, ' ');
            const normName = fund.fund_name.toLowerCase().replace(/-/g, ' ').replace(/\s+/g, ' ');
            const normAMC = fund.amc.toLowerCase().replace(/-/g, ' ').replace(/\s+/g, ' ');
            const normCat = fund.category.toLowerCase().replace(/-/g, ' ').replace(/\s+/g, ' ');

            const matchesName = normName.includes(normQuery) || fund.fund_name.toLowerCase().includes(rawQuery);
            const matchesAMC = normAMC.includes(normQuery) || fund.amc.toLowerCase().includes(rawQuery);
            const matchesCat = normCat.includes(normQuery) || fund.category.toLowerCase().includes(rawQuery);

            // Match fund initials / abbreviations (e.g. ASSF for Al Ameen Shariah Stock Fund)
            const initials = fund.fund_name.split(/\s+/).map(w => w[0]).join('').toLowerCase();
            const matchesInitials = rawQuery.length >= 3 && initials.includes(rawQuery.replace(/[^a-z]/g, ''));

            if (!matchesName && !matchesAMC && !matchesCat && !matchesInitials) return false;
        }

        return true;
    });

    // Sort Logic
    filtered.sort((a, b) => {
        if (sortVal === 'name_asc') {
            return a.fund_name.localeCompare(b.fund_name);
        }
        
        let valA, valB;
        if (sortVal === 'score_desc') {
            valA = parseFloat(a.screener_score) || 0;
            valB = parseFloat(b.screener_score) || 0;
        } else if (sortVal === 'returns_1d_desc') {
            valA = parseFloatReturn(a.returns['1d']) ?? -9999;
            valB = parseFloatReturn(b.returns['1d']) ?? -9999;
        } else if (sortVal === 'returns_ytd_desc') {
            valA = parseFloatReturn(a.returns.ytd) ?? -9999;
            valB = parseFloatReturn(b.returns.ytd) ?? -9999;
        } else if (sortVal === 'returns_365d_desc') {
            valA = parseFloatReturn(a.returns['365d']) ?? -9999;
            valB = parseFloatReturn(b.returns['365d']) ?? -9999;
        } else if (sortVal === 'returns_3y_desc') {
            valA = parseFloatReturn(a.returns['3y']) ?? -9999;
            valB = parseFloatReturn(b.returns['3y']) ?? -9999;
        } else if (sortVal === 'nav_desc') {
            valA = parseFloat(a.nav.replace(/,/g, '')) ?? 0;
            valB = parseFloat(b.nav.replace(/,/g, '')) ?? 0;
        } else if (sortVal === 'ter_asc') {
            valA = parseFloat(a.ter_ytd) || 9999;
            valB = parseFloat(b.ter_ytd) || 9999;
            return valA - valB; // Ascending: lowest to highest
        } else if (sortVal === 'ter_desc') {
            valA = parseFloat(a.ter_ytd) || -9999;
            valB = parseFloat(b.ter_ytd) || -9999;
            return valB - valA; // Descending: highest to lowest
        }
        return valB - valA;
    });

    document.getElementById('filtered-count').innerText = filtered.length;

    if (filtered.length === 0) {
        tbody.innerHTML = `<tr><td colspan="12" style="text-align:center; padding: 40px; color: var(--text-muted);">No funds matched your current filters. Clear filters and try searching something else.</td></tr>`;
        return;
    }

    // Render Paginated rows
    filtered.slice(0, 80).forEach(fund => {
        const tr = document.createElement('tr');
        tr.style.cursor = 'pointer';
        attachFundDetailsTrigger(tr, fund.fund_name);
        
        const ytd = parseFloatReturn(fund.returns.ytd);
        const y1d = parseFloatReturn(fund.returns['1d']);
        const y365 = parseFloatReturn(fund.returns['365d']);
        const y3y = parseFloatReturn(fund.returns['3y']);

        const y1dClass = y1d === null ? 'na' : (y1d < 0 ? 'negative' : '');
        const ytdClass = ytd === null ? 'na' : (ytd < 0 ? 'negative' : '');
        const y365Class = y365 === null ? 'na' : (y365 < 0 ? 'negative' : '');
        const y3yClass = y3y === null ? 'na' : (y3y < 0 ? 'negative' : '');

        tr.innerHTML = `
            <td><span style="font-weight:700; color:var(--accent-cyan); font-size:1.05rem;">${fund.screener_score}</span></td>
            <td>
                <button type="button" class="fund-open-button" aria-label="Open fund details">
                    <span class="fund-td-name">${fund.fund_name}</span>
                    <span class="fund-open-hint">Open details</span>
                </button>
                <div class="fund-td-amc">${fund.amc} ${fund.is_shariah ? '<span class="badge-shariah-tag"><i class="fa-solid fa-mosque"></i> Shariah</span>' : ''}</div>
            </td>
            <td><span style="font-size:0.8rem; color:var(--text-secondary);">${fund.category}</span></td>
            <td><span class="badge-risk ${fund.risk_level.toLowerCase()}">${fund.risk_level}</span></td>
            <td><span style="font-size:0.82rem; font-weight:600; color:var(--accent-gold);">${fund.rating}</span></td>
            <td style="font-weight:600;">
                Rs. ${parseFloat(fund.nav).toLocaleString()}
                ${(() => {
                    if (!psxIndexData || !isEquityFund(fund)) return '';
                    const est = computeImpliedNavEstimate(fund, psxIndexData);
                    if (!est) return '';
                    const estSign = est.estChangePct >= 0 ? '+' : '';
                    const estColor = est.estChangePct >= 0 ? 'var(--accent-green)' : 'var(--accent-red)';
                    return `<div style="font-size:0.68rem; font-weight:600; color:${estColor}; margin-top:2px;">Est. today: Rs. ${est.impliedNav.toFixed(2)} (${estSign}${formatPctMove(est.estChangePct)}%)</div>`;
                })()}
            </td>
            <td style="font-weight:600; color:var(--text-secondary);">${fund.ter_ytd === 'N/A' ? 'N/A' : fund.ter_ytd + '%'}${fund.is_ter_estimated ? '*' : ''}</td>
            <td>
                ${(function() {
                    const r1dRaw = parseFloatReturn(fund.returns['1d']);
                    if (r1dRaw === null) return `<span class="return-val na">N/A</span>`;
                    const details = getDailyChangeDetails(fund);
                    const colorClass = details.percent < 0 ? 'negative' : '';
                    const sign = details.percent > 0 ? '+' : '';
                    if (details.isAnnualized) {
                        return `<span class="return-val ${colorClass}" style="font-weight:600; display:block;">
                            ${sign}${details.rawPercent.toFixed(1)}% <span style="font-size:0.65rem; font-weight:500;">p.a.</span>
                        </span>
                        <span style="font-size:0.65rem; color:var(--text-muted); display:block; margin-top:2px;">
                            ${sign}Rs. ${Math.abs(details.rupee).toFixed(4)}
                        </span>`;
                    } else {
                        return `<span class="return-val ${colorClass}" style="font-weight:600; display:block;">
                            ${sign}${details.rawPercent.toFixed(2)}%
                        </span>
                        <span style="font-size:0.65rem; color:var(--text-muted); display:block; margin-top:2px;">
                            ${sign}Rs. ${Math.abs(details.rupee).toFixed(2)}
                        </span>`;
                    }
                })()}
            </td>
            <td><span class="return-val ${ytdClass}">${ytd !== null ? ytd.toFixed(2) + '%' : 'N/A'}</span></td>
            <td><span class="return-val ${y365Class}">${y365 !== null ? y365.toFixed(2) + '%' : 'N/A'}</span></td>
            <td><span class="return-val ${y3yClass}">${y3y !== null ? y3y.toFixed(2) + '%' : 'N/A'}</span></td>
            <td>
                <div style="display:flex; gap:6px;">
                    <button type="button" class="btn-icon" data-fund-action="compare" title="Add to Compare">
                        <i class="fa-solid fa-scale-balanced"></i>
                    </button>
                    <button type="button" class="btn-icon" data-fund-action="portfolio" title="Add to Portfolio">
                        <i class="fa-solid fa-plus"></i>
                    </button>
                </div>
            </td>
        `;
        tr.querySelector('[data-fund-action="compare"]').addEventListener('click', (event) => {
            event.stopPropagation();
            window.triggerCompareAddition(fund.fund_name);
        });
        tr.querySelector('[data-fund-action="portfolio"]').addEventListener('click', (event) => {
            event.stopPropagation();
            window.triggerPortfolioAddition(fund.fund_name);
        });
        tbody.appendChild(tr);
    });
}

// Trigger comparison select filling from directory list
window.triggerCompareAddition = function(fundName) {
    const sel1 = document.getElementById('compare-select-1');
    const sel2 = document.getElementById('compare-select-2');
    const sel3 = document.getElementById('compare-select-3');

    if (!sel1.value) {
        sel1.value = fundName;
    } else if (!sel2.value) {
        sel2.value = fundName;
    } else {
        sel3.value = fundName;
    }
    
    // Switch to compare tab
    document.getElementById('btn-compare').click();
    updateComparisonWorkspace();
};

// Trigger portfolio addition from directory list
window.triggerPortfolioAddition = function(fundName) {
    document.getElementById('portfolio-fund-select').value = fundName;
    document.getElementById('btn-portfolio').click();
    addFundToPortfolio();
};

// ==========================================================================
// COMPARE LOGIC
// ==========================================================================
function updateComparisonWorkspace() {
    const f1 = document.getElementById('compare-select-1').value;
    const f2 = document.getElementById('compare-select-2').value;
    const f3 = document.getElementById('compare-select-3').value;
    
    const workspace = document.getElementById('compare-workspace');
    
    // Get objects
    const selectedFunds = [f1, f2, f3]
        .filter(name => name !== "")
        .map(name => fundsData.find(fund => fund.fund_name === name));
        
    if (selectedFunds.length === 0) {
        workspace.innerHTML = `
            <div class="no-selection-placeholder">
                <i class="fa-solid fa-scale-unbalanced-flip"></i>
                <p>Please select at least two funds above to start comparing.</p>
            </div>
        `;
        return;
    }

    // Build comparison grid
    let headersHTML = `<th>Performance Metrics</th>`;
    let sectorHTML = `<td><strong>Sector</strong></td>`;
    let amcHTML = `<td><strong>AMC</strong></td>`;
    let categoryHTML = `<td><strong>Category</strong></td>`;
    let riskHTML = `<td><strong>Risk Profile</strong></td>`;
    let ratingHTML = `<td><strong>Rating</strong></td>`;
    let scoreHTML = `<td><strong>Screener Score</strong></td>`;
    let navHTML = `<td><strong>NAV Unit Price</strong></td>`;
    let inceptionHTML = `<td><strong>Inception Date</strong></td>`;
    let loadHTML = `<td><strong>Loads (Front/Back/Contingent)</strong></td>`;
    let terHTML = `<td><strong>Expense Ratio (TER YTD)</strong></td>`;
    let mfHTML = `<td><strong>Management Fee (MF)</strong></td>`;
    let trusteeHTML = `<td><strong>Trustee</strong></td>`;
    
    // Returns rows
    let r1dHTML = `<td><strong>1 Day Return</strong></td>`;
    let r30dHTML = `<td><strong>30 Days Return</strong></td>`;
    let rYtdHTML = `<td><strong>YTD Return</strong></td>`;
    let r1yHTML = `<td><strong>365 Days (1 Yr)</strong></td>`;
    let r2yHTML = `<td><strong>2 Years Return</strong></td>`;
    let r3yHTML = `<td><strong>3 Years Return</strong></td>`;

    selectedFunds.forEach(fund => {
        headersHTML += `<th class="compare-col-header">${fund.fund_name}</th>`;
        sectorHTML += `<td class="compare-val">${fund.sector}</td>`;
        amcHTML += `<td class="compare-val">${fund.amc}</td>`;
        categoryHTML += `<td class="compare-val">${fund.category}</td>`;
        riskHTML += `<td class="compare-val"><span class="badge-risk ${fund.risk_level.toLowerCase()}">${fund.risk_level}</span></td>`;
        ratingHTML += `<td class="compare-val" style="color:var(--accent-gold); font-weight:700;">${fund.rating}</td>`;
        scoreHTML += `<td class="compare-val highlight" style="color:var(--accent-cyan); font-weight:800;">${fund.screener_score}/100</td>`;
        navHTML += `<td class="compare-val highlight" style="font-weight:700;">Rs. ${fund.nav}</td>`;
        inceptionHTML += `<td class="compare-val">${fund.inception_date}</td>`;
        loadHTML += `<td class="compare-val">${fund.front_end_load}% / ${fund.back_end_load}% / ${fund.contingent_load}%</td>`;
        terHTML += `<td class="compare-val">${fund.ter_ytd === 'N/A' ? 'N/A' : fund.ter_ytd + '%'}${fund.is_ter_estimated ? '*' : ''}</td>`;
        mfHTML += `<td class="compare-val">${fund.management_fee === 'N/A' ? 'N/A' : fund.management_fee + '%'}</td>`;
        trusteeHTML += `<td class="compare-val">${fund.trustee}</td>`;

        const renderReturnValCell = (valStr) => {
            const valNum = parseFloatReturn(valStr);
            if (valNum === null) return `<td class="compare-val" style="color:var(--text-muted);">N/A</td>`;
            const colorClass = valNum < 0 ? 'color: var(--accent-red);' : 'color: var(--accent-green); font-weight:700;';
            return `<td class="compare-val highlight" style="${colorClass}">${valNum.toFixed(2)}%</td>`;
        };

        r1dHTML += renderReturnValCell(fund.returns['1d']);
        r30dHTML += renderReturnValCell(fund.returns['30d']);
        rYtdHTML += renderReturnValCell(fund.returns.ytd);
        r1yHTML += renderReturnValCell(fund.returns['365d']);
        r2yHTML += renderReturnValCell(fund.returns['2y']);
        r3yHTML += renderReturnValCell(fund.returns['3y']);
    });

    workspace.innerHTML = `
        <table class="compare-table">
            <thead>
                <tr>${headersHTML}</tr>
            </thead>
            <tbody>
                <tr>${amcHTML}</tr>
                <tr>${categoryHTML}</tr>
                <tr>${riskHTML}</tr>
                <tr>${ratingHTML}</tr>
                <tr>${scoreHTML}</tr>
                <tr>${navHTML}</tr>
                <tr>${inceptionHTML}</tr>
                <tr>${loadHTML}</tr>
                <tr>${terHTML}</tr>
                <tr>${mfHTML}</tr>
                <tr>${trusteeHTML}</tr>
                <tr>${sectorHTML}</tr>
                <tr style="border-top: 2px solid var(--border-color);"><td colspan="${selectedFunds.length + 1}" style="font-weight:700; padding:10px 20px; font-size:0.75rem; text-transform:uppercase; color:var(--text-secondary);">Returns & Historical Yields</td></tr>
                <tr>${r1dHTML}</tr>
                <tr>${r30dHTML}</tr>
                <tr>${rYtdHTML}</tr>
                <tr>${r1yHTML}</tr>
                <tr>${r2yHTML}</tr>
                <tr>${r3yHTML}</tr>
            </tbody>
        </table>
    `;
}

// ==========================================================================
// PORTFOLIO BUILDER LOGIC
// ==========================================================================
function addFundToPortfolio() {
    const select = document.getElementById('portfolio-fund-select');
    const fundName = select.value;
    if (!fundName) return;

    // Check if already exists
    if (portfolioItems.some(item => item.fund_name === fundName)) {
        alert("This fund is already added to your allocation portfolio.");
        return;
    }

    portfolioItems.push({
        fund_name: fundName,
        weight: 0
    });

    // Auto balance weights if we have space or set remaining to 100
    redistributePortfolioWeights();
    renderPortfolioList();
    updatePortfolioAnalytics();
}

function redistributePortfolioWeights() {
    const count = portfolioItems.length;
    if (count === 0) return;
    const baseWeight = Math.floor(100 / count);
    let total = 0;
    
    portfolioItems.forEach((item, idx) => {
        if (idx === count - 1) {
            item.weight = 100 - total; // Remaining balance to equal exactly 100
        } else {
            item.weight = baseWeight;
            total += baseWeight;
        }
    });
}

function deletePortfolioItem(idx) {
    portfolioItems.splice(idx, 1);
    redistributePortfolioWeights();
    renderPortfolioList();
    updatePortfolioAnalytics();
}

function renderPortfolioList() {
    const listContainer = document.getElementById('portfolio-items-list');
    listContainer.innerHTML = '';
    
    if (portfolioItems.length === 0) {
        listContainer.innerHTML = `
            <div class="empty-portfolio-note">
                <i class="fa-solid fa-wallet"></i>
                <p>No funds added. Select a fund from the dropdown above to construct your asset portfolio.</p>
            </div>
        `;
        return;
    }

    portfolioItems.forEach((item, idx) => {
        const fundObj = fundsData.find(f => f.fund_name === item.fund_name);
        const div = document.createElement('div');
        div.className = 'portfolio-item';
        div.innerHTML = `
            <div class="p-item-header">
                <div class="p-item-title">
                    <span class="p-item-name">${item.fund_name}</span>
                    <div class="p-item-cat">${fundObj.category} | Risk: ${fundObj.risk_level}</div>
                </div>
                <button class="p-item-delete" onclick="deletePortfolioItem(${idx})"><i class="fa-solid fa-trash-can"></i></button>
            </div>
            <div class="p-item-control">
                <input type="range" class="p-item-slider" min="0" max="100" value="${item.weight}" oninput="updateItemWeight(${idx}, this.value)">
                <span class="p-item-weight-display">${item.weight}%</span>
            </div>
        `;
        listContainer.appendChild(div);
    });
}

window.updateItemWeight = function(idx, val) {
    portfolioItems[idx].weight = parseInt(val);
    
    // Update display labels directly for speed
    const displays = document.querySelectorAll('.p-item-weight-display');
    if (displays[idx]) {
        displays[idx].innerText = val + '%';
    }
    
    updatePortfolioAnalytics();
};

function updatePortfolioAnalytics() {
    let totalAlloc = 0;
    let weightedYTD = 0;
    let weighted1Y = 0;
    let highRiskWeight = 0;
    let lowRiskWeight = 0;
    let medRiskWeight = 0;

    portfolioItems.forEach(item => {
        totalAlloc += item.weight;
        const fundObj = fundsData.find(f => f.fund_name === item.fund_name);
        
        const ytd = parseFloatReturn(fundObj.returns.ytd) ?? 0;
        const y1y = parseFloatReturn(fundObj.returns['365d']) ?? 0;

        weightedYTD += ytd * (item.weight / 100);
        weighted1Y += y1y * (item.weight / 100);

        if (fundObj.risk_level === 'High') highRiskWeight += item.weight;
        else if (fundObj.risk_level === 'Low') lowRiskWeight += item.weight;
        else medRiskWeight += item.weight;
    });

    const allocBar = document.getElementById('portfolio-alloc-total');
    allocBar.innerText = totalAlloc + '%';
    
    const progressFill = document.getElementById('portfolio-progress-fill');
    progressFill.style.width = Math.min(totalAlloc, 100) + '%';

    if (totalAlloc === 100) {
        allocBar.className = "allocation-value valid";
        progressFill.style.backgroundColor = "var(--accent-green)";
    } else {
        allocBar.className = "allocation-value warning";
        progressFill.style.backgroundColor = "var(--accent-cyan)";
    }

    // Display Weighted Returns
    if (portfolioItems.length > 0) {
        document.getElementById('portfolio-weighted-ytd').innerText = weightedYTD.toFixed(2) + '%';
        document.getElementById('portfolio-weighted-1y').innerText = weighted1Y.toFixed(2) + '%';
        
        // Overall Risk class determine
        let riskClass = "Medium";
        if (highRiskWeight > 50) riskClass = "High (Aggressive)";
        else if (lowRiskWeight > 60) riskClass = "Low (Conservative)";
        else riskClass = "Medium (Moderate)";
        
        document.getElementById('portfolio-risk-profile').innerText = riskClass;

        // Run scenario projection
        const principal = parseFloat(document.getElementById('portfolio-sim-amount').value) || 0;
        const simYield = weightedYTD / 100;
        const projectedValue = principal * (1 + simYield);
        
        document.getElementById('portfolio-sim-result').innerText = "Rs. " + Math.round(projectedValue).toLocaleString();
    } else {
        document.getElementById('portfolio-weighted-ytd').innerText = "--%";
        document.getElementById('portfolio-weighted-1y').innerText = "--%";
        document.getElementById('portfolio-risk-profile').innerText = "--";
        document.getElementById('portfolio-sim-result').innerText = "Rs. --";
    }

    updatePortfolioChart();
}

function updatePortfolioChart() {
    const ctx = document.getElementById('portfolio-pie-chart').getContext('2d');
    
    // Destroy existing instance if it exists
    if (portfolioChartInstance) {
        portfolioChartInstance.destroy();
    }

    if (portfolioItems.length === 0) return;

    const labels = portfolioItems.map(item => {
        // Truncate name
        return item.fund_name.length > 20 ? item.fund_name.substring(0, 20) + '...' : item.fund_name;
    });
    const data = portfolioItems.map(item => item.weight);
    
    const colors = [
        'rgba(6, 182, 212, 0.7)',
        'rgba(16, 185, 129, 0.7)',
        'rgba(245, 158, 11, 0.7)',
        'rgba(139, 92, 246, 0.7)',
        'rgba(59, 130, 246, 0.7)',
        'rgba(239, 68, 68, 0.7)'
    ];

    portfolioChartInstance = new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels: labels,
            datasets: [{
                data: data,
                backgroundColor: colors.slice(0, portfolioItems.length),
                borderColor: '#10141f',
                borderWidth: 2
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: {
                    position: 'bottom',
                    labels: {
                        color: '#9ca3af',
                        font: { size: 9, family: 'Inter' }
                    }
                }
            }
        }
    });
}

// ==========================================================================
// CALC GROWTH SIMULATOR LOGIC
// ==========================================================================
function prefillExpectedReturn() {
    const fundName = document.getElementById('calc-fund').value;
    const fundObj = fundsData.find(f => f.fund_name === fundName);
    if (fundObj) {
        // Prefill expected return using 365d yield if numeric, fallback to YTD
        let expected = parseFloatReturn(fundObj.returns['365d']) || parseFloatReturn(fundObj.returns.ytd) || 12.0;
        if (expected <= 0) expected = 12.0;
        document.getElementById('calc-expected-return').value = expected.toFixed(1);
    }
}

function calculateGrowth() {
    const initial = parseFloat(document.getElementById('calc-initial').value) || 0;
    const monthly = parseFloat(document.getElementById('calc-monthly').value) || 0;
    const years = parseInt(document.getElementById('calc-years').value) || 5;
    const annualReturn = parseFloat(document.getElementById('calc-expected-return').value) || 0;

    const months = years * 12;
    const r = (annualReturn / 100) / 12; // Monthly rate

    let totalContribution = initial;
    let balance = initial;
    
    // Datasets for chart
    let contributionsArr = [initial];
    let futureValuesArr = [initial];
    let labelsArr = ['Start'];

    for (let month = 1; month <= months; month++) {
        balance = balance * (1 + r) + monthly;
        totalContribution += monthly;
        
        // Push annually
        if (month % 12 === 0) {
            labelsArr.push('Yr ' + (month / 12));
            contributionsArr.push(totalContribution);
            futureValuesArr.push(Math.round(balance));
        }
    }

    // Display summary numbers
    document.getElementById('calc-total-invested').innerText = "Rs. " + Math.round(totalContribution).toLocaleString();
    document.getElementById('calc-future-value').innerText = "Rs. " + Math.round(balance).toLocaleString();
    document.getElementById('calc-profit-earned').innerText = "Rs. " + Math.round(balance - totalContribution).toLocaleString();

    // Render Chart
    const ctx = document.getElementById('calc-growth-chart').getContext('2d');
    if (calcChartInstance) {
        calcChartInstance.destroy();
    }

    calcChartInstance = new Chart(ctx, {
        type: 'line',
        data: {
            labels: labelsArr,
            datasets: [
                {
                    label: 'Invested Capital',
                    data: contributionsArr,
                    borderColor: 'rgba(156, 163, 175, 0.8)',
                    backgroundColor: 'rgba(156, 163, 175, 0.1)',
                    fill: true,
                    tension: 0.2
                },
                {
                    label: 'Projected Portfolio Value',
                    data: futureValuesArr,
                    borderColor: 'rgba(6, 182, 212, 1)',
                    backgroundColor: 'rgba(6, 182, 212, 0.15)',
                    fill: true,
                    tension: 0.2
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: {
                    labels: { color: '#9ca3af', font: { family: 'Inter' } }
                }
            },
            scales: {
                x: {
                    grid: { color: 'rgba(255, 255, 255, 0.05)' },
                    ticks: { color: '#9ca3af', font: { family: 'Inter' } }
                },
                y: {
                    grid: { color: 'rgba(255, 255, 255, 0.05)' },
                    ticks: {
                        color: '#9ca3af',
                        font: { family: 'Inter' },
                        callback: function(value) {
                            return 'Rs. ' + (value >= 1e5 ? (value / 1e5).toFixed(1) + ' Lac' : value.toLocaleString());
                        }
                    }
                }
            }
        }
    });
}

let modalChartInstance = null;
let _currentModalFund = null;


window.showFundDetails = function(fundName) {
    if (!fundName) return;
    let fund = fundsData.find(f => f.fund_name === fundName);
    if (!fund) {
        const clean = String(fundName).replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/\\'/g, "'").trim().toLowerCase();
        fund = fundsData.find(f => f.fund_name.toLowerCase().trim() === clean || f.fund_name.toLowerCase().replace(/[^a-z0-9]/g, '') === clean.replace(/[^a-z0-9]/g, ''));
    }
    if (!fund) {
        console.warn("Fund not found for:", fundName);
        return;
    }
    _currentModalFund = fund;

    // Open first. Optional history/chart work must never make a tap look unresponsive.
    const modal = document.getElementById('fund-details-modal');
    if (!modal) {
        console.error('Fund details modal is missing from the page');
        return;
    }
    modal.style.display = 'block';
    modal.scrollTop = 0;
    modal.setAttribute('aria-hidden', 'false');
    document.getElementById('modal-fund-name').innerText = fund.fund_name;
    document.getElementById('modal-fund-amc').innerText = fund.amc;

    try {

    // Fill textual details
    document.getElementById('modal-fund-name').innerText = fund.fund_name;
    document.getElementById('modal-fund-amc').innerText = fund.amc;
    
    const shariahEl = document.getElementById('modal-fund-shariah');
    if (fund.is_shariah) {
        shariahEl.style.display = 'inline-flex';
    } else {
        shariahEl.style.display = 'none';
    }

    document.getElementById('modal-category').innerText = fund.category;
    document.getElementById('modal-risk').innerHTML = `<span class="badge-risk ${fund.risk_level.toLowerCase()}">${fund.risk_level}</span>`;
    document.getElementById('modal-rating').innerText = fund.rating;
    document.getElementById('modal-nav').innerText = `Rs. ${fund.nav}`;
    const offerPriceEl = document.getElementById('modal-offer-price');
    if (offerPriceEl) offerPriceEl.innerText = fund.offer && fund.offer !== 'N/A' ? `Rs. ${fund.offer}` : 'N/A';
    
    // Daily Change calculation and display
    const details = getDailyChangeDetails(fund);
    const dcEl = document.getElementById('modal-daily-change');
    if (dcEl) {
        dcEl.innerHTML = details.display;
        if (details.rupee < 0) {
            dcEl.style.color = 'var(--accent-red)';
        } else if (details.rupee > 0) {
            dcEl.style.color = 'var(--accent-green)';
        } else {
            dcEl.style.color = 'var(--text-muted)';
        }
    }

    document.getElementById('modal-date').innerText = fund.validity_date;
    document.getElementById('modal-inception').innerText = fund.inception_date;
    document.getElementById('modal-m-fee').innerText = fund.management_fee === 'N/A' ? 'N/A' : fund.management_fee + '%';
    document.getElementById('modal-ter-ytd').innerHTML = fund.ter_ytd === 'N/A' ? 'N/A' : (fund.ter_ytd + '%' + (fund.is_ter_estimated ? ' <span style="font-size:0.75rem; color:var(--text-muted); font-style:italic;">(Estimated due to AMC reset)</span>' : ''));
    document.getElementById('modal-loads').innerText = `Front: ${fund.front_end_load}% / Back: ${fund.back_end_load}% / Contingent: ${fund.contingent_load}%`;
    document.getElementById('modal-trustee').innerText = fund.trustee;
    document.getElementById('modal-score').innerText = `${fund.screener_score} / 100`;

    // --- Category-aware entry context (+ live implied intraday estimate for equity funds) ---
    const estNavEl = document.getElementById('modal-est-nav');
    if (estNavEl) {
        try {
            let liveEstHtml = '';
            if (isEquityFund(fund) && psxIndexData) {
                const est = computeImpliedNavEstimate(fund, psxIndexData);
                if (est) {
                    const estClass = est.estChangePct >= 0 ? 'est-nav-up' : '';
                    const estSign = est.estChangePct >= 0 ? '+' : '';
                    const amtSign = est.estChangeAmt >= 0 ? '+' : '-';
                    const sourceTag = livePsxState.status === 'live' ? 'Live PSX' : 'Cached PSX';
                    liveEstHtml = `
                        <div class="est-nav-box ${estClass}" style="margin-bottom: 10px;">
                            <div class="est-nav-price">Est. Today (Implied): Rs. ${est.impliedNav.toFixed(4)}</div>
                            <div class="est-nav-basis">${estSign}${formatPctMove(est.estChangePct)}% (${amtSign}Rs. ${Math.abs(est.estChangeAmt).toFixed(4)}) · ${est.benchmarkLabel} ${est.benchmarkMoveStr} (β ${est.beta})</div>
                            <div class="est-nav-disclaimer">${sourceTag} as of ${escapeHtml(est.asOf || 'Latest')} · Official close: Rs. ${est.officialNav.toFixed(4)} (${escapeHtml(fund.validity_date || 'Latest')})</div>
                        </div>`;
                }
            }
            if (typeof InvestmentAnalysis !== 'undefined') {
                const entry = InvestmentAnalysis.analyseFund(fund, navArchive[fund.fund_name] || []);
                const contextClass = entry.kind === 'money-market' || entry.kind === 'income' ? 'est-nav-up' : '';
                estNavEl.innerHTML = `${liveEstHtml}
                    <div class="est-nav-box ${contextClass}">
                        <div class="est-nav-price" style="font-size:0.92rem;">${entry.label}</div>
                        <div class="est-nav-basis">${entry.detail}</div>
                        <div class="est-nav-disclaimer">Use the AMC's own cut-off time and confirmed offer price before placing an order.</div>
                    </div>`;
            } else {
                estNavEl.innerHTML = `${liveEstHtml}<div class="est-nav-box"><div class="est-nav-basis">Category: ${fund.category}</div></div>`;
            }
        } catch (e) {
            console.warn("Entry context analysis failed:", e);
            estNavEl.innerHTML = `<div class="est-nav-box"><div class="est-nav-basis">Category: ${fund.category}</div></div>`;
        }
    }

    // Populate Dividend History
    const divSection = document.getElementById('modal-dividends-section');
    const divBody = document.getElementById('modal-dividends-tbody');
    const compSection = document.getElementById('modal-dividends-comparison');
    const compBars = document.getElementById('dividends-comparison-bars');
    const dividends = fund.dividends || [];
    
    if (dividends.length > 0) {
        divBody.innerHTML = dividends.map(d => {
            const payout = parseFloat(d.payout_per_unit) || 0;
            const exNav = parseFloat(d.ex_nav) || 0;
            let yieldStr = '--';
            if (exNav > 0) {
                yieldStr = ((payout / exNav) * 100).toFixed(2) + '%';
            }
            return `
                <tr>
                    <td>${d.date || 'N/A'}</td>
                    <td style="font-weight:600; color:var(--accent-cyan);">Rs. ${payout.toFixed(2)}</td>
                    <td>${exNav > 0 ? 'Rs. ' + exNav.toFixed(2) : 'N/A'}</td>
                    <td style="font-weight:600; color:var(--accent-green);">${yieldStr}</td>
                </tr>`;
        }).join('');
        if (divSection) divSection.style.display = 'block';
        
        // Group and render annual payouts comparison
        const annualSum = {};
        dividends.forEach(d => {
            const yearMatch = d.date ? d.date.match(/\d{4}/) : null;
            const year = yearMatch ? yearMatch[0] : null;
            if (year) {
                const val = parseFloat(d.payout_per_unit) || 0;
                annualSum[year] = (annualSum[year] || 0) + val;
            }
        });
        
        const years = Object.keys(annualSum).sort((a, b) => b - a);
        if (years.length > 0) {
            const maxVal = Math.max(...Object.values(annualSum), 1);
            compBars.innerHTML = years.map(yr => {
                const total = annualSum[yr];
                const pct = (total / maxVal) * 100;
                return `
                    <div class="comparison-row" style="display: flex; align-items: center; gap: 10px; font-size: 0.8rem; margin-bottom: 4px;">
                        <span style="flex: 0 0 50px; font-weight: 600; color: var(--text-secondary);">${yr}</span>
                        <div style="flex-grow: 1; background: rgba(255,255,255,0.06); height: 8px; border-radius: 4px; overflow: hidden;">
                            <div style="background: var(--accent-green); height: 100%; width: ${pct}%; border-radius: 4px;"></div>
                        </div>
                        <span style="flex: 0 0 85px; text-align: right; font-weight: 700; color: var(--text-primary);">Rs. ${total.toFixed(2)}</span>
                    </div>
                `;
            }).join('');
            if (compSection) compSection.style.display = 'block';
        } else {
            if (compSection) compSection.style.display = 'none';
        }
    } else {
        if (divSection) divSection.style.display = 'none';
        if (compSection) compSection.style.display = 'none';
    }

    // Helper function to normalize any date string to YYYY-MM-DD
    function normalizeISO(str) {
        if (!str) return '';
        str = String(str).trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
        const d = new Date(str);
        if (!isNaN(d.getTime())) {
            const year = d.getFullYear();
            const month = String(d.getMonth() + 1).padStart(2, '0');
            const day = String(d.getDate()).padStart(2, '0');
            return `${year}-${month}-${day}`;
        }
        return str;
    }

    const modalImpliedBanner = document.getElementById('modal-implied-nav-banner');
    if (modalImpliedBanner) {
        const est = computeImpliedNavEstimate(fund, psxIndexData);
        if (est && fund.major_category === 'Stock') {
            const sign = est.estChangePct >= 0 ? '+' : '';
            const color = est.estChangePct >= 0 ? 'var(--accent-green)' : 'var(--accent-red)';
            document.getElementById('modal-implied-nav-val').textContent = `Rs. ${est.impliedNav.toFixed(4)}`;
            const chgEl = document.getElementById('modal-implied-nav-chg');
            chgEl.textContent = `${sign}${est.estChangeAmt.toFixed(4)} (${sign}${est.estChangePct.toFixed(2)}%)`;
            chgEl.style.color = color;
            document.getElementById('modal-implied-nav-sub').textContent = `Based on ${est.benchmarkLabel} (${est.benchmarkMoveStr}) · β ${est.beta} vs Official Rs. ${est.officialNav.toFixed(4)} (${fund.validity_date || 'Latest'})`;
            modalImpliedBanner.style.display = 'block';
        } else {
            modalImpliedBanner.style.display = 'none';
        }
    }

    // --- Last 5 Business Days Official NAVs Table ---
    const recentSection = document.getElementById('modal-recent-days-section');
    const recentTbody = document.getElementById('modal-recent-days-tbody');
    
    if (recentSection && recentTbody) {
        const archiveEntries = navArchive[fund.fund_name] || [];
        const dateMap = new Map();
        
        // 1. Add historical archive entries
        archiveEntries.forEach(e => {
            const iso = normalizeISO(e.date);
            const val = parseFloat(e.nav) || 0;
            if (iso && val > 0) {
                dateMap.set(iso, val);
            }
        });
        
        // 2. Add/overwrite with latest official NAV from fund object
        const currentNavVal = parseFloat(fund.nav) || 0;
        const currentIsoDate = normalizeISO(fund.validity_date) || normalizeISO(new Date().toISOString().split('T')[0]);
        if (currentNavVal > 0 && currentIsoDate) {
            dateMap.set(currentIsoDate, currentNavVal); // Overwrite with newest official NAV
        }
        
        // 3. Filter out weekend dates (Saturday & Sunday), sort descending (newest first) and take top 10
        const sortedDates = Array.from(dateMap.keys())
            .filter(isoDate => {
                const parts = isoDate.split('-');
                if (parts.length === 3) {
                    const y = parseInt(parts[0], 10);
                    const m = parseInt(parts[1], 10) - 1;
                    const d = parseInt(parts[2], 10);
                    const dayOfWeek = new Date(y, m, d).getDay();
                    return dayOfWeek !== 0 && dayOfWeek !== 6; // Exclude Sunday (0) and Saturday (6)
                }
                return true;
            })
            .sort().reverse();
        const last10Dates = sortedDates.slice(0, 10);
        
        if (last10Dates.length > 0) {
            recentTbody.innerHTML = last10Dates.map((isoDate, idx) => {
                const navVal = dateMap.get(isoDate);
                const parts = isoDate.split('-');
                let dateStr = isoDate;
                if (parts.length === 3) {
                    const y = parseInt(parts[0], 10);
                    const m = parseInt(parts[1], 10) - 1;
                    const d = parseInt(parts[2], 10);
                    const dateObj = new Date(y, m, d);
                    const dayName = dateObj.toLocaleDateString('en-US', { weekday: 'short' });
                    const monthName = dateObj.toLocaleDateString('en-US', { month: 'short' });
                    dateStr = `${dayName}, ${monthName} ${d}`;
                    if (idx === 0) dateStr += ' (Latest)';
                }
                
                let changeStr = '--';
                let changeColor = 'var(--text-muted)';
                if (idx < last10Dates.length - 1) {
                    const prevNav = dateMap.get(last10Dates[idx + 1]);
                    if (prevNav > 0) {
                        const diff = navVal - prevNav;
                        const diffPct = (diff / prevNav) * 100;
                        const sign = diff >= 0 ? '+' : '';
                        changeColor = diff >= 0 ? 'var(--accent-green)' : 'var(--accent-red)';
                        changeStr = `${sign}${diff.toFixed(4)} (${sign}${diffPct.toFixed(2)}%)`;
                    }
                }
                
                return `
                    <tr style="border-bottom: 1px solid rgba(255,255,255,0.04);">
                        <td style="padding: 6px 4px; font-weight: 600; color: var(--text-primary);">${dateStr}</td>
                        <td style="padding: 6px 4px; text-align: right; font-weight: 700; color: var(--accent-cyan);">Rs. ${navVal.toFixed(4)}</td>
                        <td style="padding: 6px 4px; text-align: right; font-weight: 600; color: ${changeColor};">${changeStr}</td>
                    </tr>
                `;
            }).join('');
            recentSection.style.display = 'block';
        } else {
            recentSection.style.display = 'none';
        }
    }

    // --- Historical entry evidence ---
    const entrySection = document.getElementById('modal-entry-analysis-section');
    if (entrySection) {
        try {
            if (typeof InvestmentAnalysis !== 'undefined') {
                const entry = InvestmentAnalysis.analyseFund(fund, navArchive[fund.fund_name] || []);
                const confidenceEl = document.getElementById('modal-entry-confidence');
                const summaryEl = document.getElementById('modal-entry-summary');
                const recordsEl = document.getElementById('modal-entry-records');
                const drawdownEl = document.getElementById('modal-entry-drawdown');
                const premiumEl = document.getElementById('modal-entry-offer-premium');
                const disclaimerEl = document.getElementById('modal-entry-disclaimer');

                if (confidenceEl) {
                    confidenceEl.textContent = `Confidence: ${entry.confidence.level}`;
                    confidenceEl.className = `analysis-badge ${entry.confidence.className}`;
                }
                if (summaryEl) summaryEl.textContent = `${entry.label}. ${entry.detail}`;
                if (recordsEl) recordsEl.textContent = `${entry.count} over ${entry.spanDays} days`;
                if (drawdownEl) drawdownEl.textContent = entry.drawdown == null ? 'N/A' : `${entry.drawdown.toFixed(2)}%`;
                if (premiumEl) premiumEl.textContent = entry.offerPremium == null ? 'N/A' : `${entry.offerPremium.toFixed(2)}%`;
                if (disclaimerEl) {
                    const distributionNote = entry.hasDistribution ? ' A distribution falls inside this range, so raw NAV movement is not treated as a bargain signal.' : '';
                    disclaimerEl.textContent = `Historical context only; it does not predict a market bottom.${distributionNote}`;
                }
                entrySection.style.display = 'block';
            } else {
                entrySection.style.display = 'none';
            }
        } catch (e) {
            console.warn("Entry analysis section error:", e);
            entrySection.style.display = 'none';
        }
    }

    // Setup add-to-portfolio button click in modal
    const addBtn = document.getElementById('modal-btn-add-portfolio');
    if (addBtn) {
        addBtn.onclick = () => {
            window.triggerPortfolioAddition(fund.fund_name);
            modal.style.display = 'none';
            modal.setAttribute('aria-hidden', 'true');
        };
    }

    // Default to projected chart
    window.switchModalChart('projected');
    } catch (error) {
        // Keep the modal usable even if an individual fund has incomplete optional data.
        console.error(`Could not render every detail for ${fund.fund_name}:`, error);
        const contextEl = document.getElementById('modal-est-nav');
        if (contextEl) {
            contextEl.innerHTML = '<div class="est-nav-box"><div class="est-nav-basis">Some optional history or chart details are unavailable for this fund. The current fund information is still shown above.</div></div>';
        }
    }
};

window.switchModalChart = function(mode) {
    const fund = _currentModalFund;
    if (!fund) return;

    const projBtn = document.getElementById('modal-chart-btn-projected');
    const histBtn = document.getElementById('modal-chart-btn-historical');
    const chartNote = document.getElementById('modal-chart-note');
    const chartTitle = document.getElementById('modal-chart-title');

    if (projBtn) projBtn.classList.toggle('active', mode === 'projected');
    if (histBtn) histBtn.classList.toggle('active', mode === 'historical');

    const archiveEntries = navArchive[fund.fund_name] || [];

    if (mode === 'historical' && archiveEntries.length >= 2) {
        // Plot real NAV archive data
        if (chartTitle) chartTitle.textContent = 'NAV Price History';
        if (chartNote) chartNote.textContent = `Showing ${archiveEntries.length} day(s) of archived NAV data. Archive grows daily each time the scraper runs.`;
        const labels = archiveEntries.map(e => e.date);
        const values = archiveEntries.map(e => parseFloat(e.nav));
        _renderModalChart(labels, values, 'NAV (Rs.)', 'rgba(16, 185, 129, 1)', 'rgba(16, 185, 129, 0.1)', v => 'Rs. ' + parseFloat(v).toFixed(4));
    } else if (mode === 'historical') {
        // Not enough archive data — fall back to trailing returns curve
        if (chartNote) chartNote.textContent = 'NAV archive is building. Run the daily scraper to accumulate data. Showing trailing returns approximation.';
        _renderTrailingReturnsChart(fund, chartTitle, chartNote);
    } else {
        // Projected mode
        _renderTrailingReturnsChart(fund, chartTitle, chartNote);
    }
};

function _renderTrailingReturnsChart(fund, chartTitle, chartNote) {
    if (chartTitle) chartTitle.textContent = '5-Year Growth Performance (Rs. 100)';
    if (chartNote) chartNote.textContent = '*Projected growth using trailing annualized returns. Years 4–5 use 3-year CAGR.';

    const base = 100;
    const r1 = parseFloatReturn(fund.returns['365d']);
    const r2 = parseFloatReturn(fund.returns['2y']);
    const r3 = parseFloatReturn(fund.returns['3y']);

    let cagr = 0.10;
    if (r3 !== null && r3 > 0) cagr = r3 / 100;
    else if (r2 !== null && r2 > 0) cagr = r2 / 100;
    else if (r1 !== null && r1 > 0) cagr = r1 / 100;

    const y0 = base;
    const y1 = r1 !== null ? base * (1 + r1/100) : base * (1 + cagr);
    const y2 = r2 !== null ? base * Math.pow(1 + r2/100, 2) : base * Math.pow(1 + cagr, 2);
    const y3 = r3 !== null ? base * Math.pow(1 + r3/100, 3) : base * Math.pow(1 + cagr, 3);
    const y4 = base * Math.pow(1 + cagr, 4);
    const y5 = base * Math.pow(1 + cagr, 5);

    const now = new Date().getFullYear();
    const labels = [now-5, now-4, now-3, now-2, now-1, now].map(String);
    const values = [y0, y1, y2, y3, y4, y5].map(Math.round);
    _renderModalChart(labels, values, 'Asset Value (Rs.)', 'rgba(6, 182, 212, 1)', 'rgba(6, 182, 212, 0.12)', v => 'Rs. ' + v);
}

function _renderModalChart(labels, values, label, borderColor, bgColor, tickFormatter) {
    const ctx = document.getElementById('modal-performance-chart').getContext('2d');
    if (modalChartInstance) modalChartInstance.destroy();
    modalChartInstance = new Chart(ctx, {
        type: 'line',
        data: {
            labels,
            datasets: [{
                label,
                data: values,
                borderColor,
                backgroundColor: bgColor,
                fill: true,
                tension: 0.3,
                borderWidth: 3,
                pointBackgroundColor: borderColor,
                pointRadius: 4
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
                x: {
                    grid: { color: 'rgba(255, 255, 255, 0.05)' },
                    ticks: { color: '#9ca3af', font: { family: 'Inter', size: 10 } }
                },
                y: {
                    grid: { color: 'rgba(255, 255, 255, 0.05)' },
                    ticks: {
                        color: '#9ca3af',
                        font: { family: 'Inter', size: 10 },
                        callback: tickFormatter
                    }
                }
            }
        }
    });
}


function updateTranchePlanner() {
    const totalEl = document.getElementById('planner-total');
    if (!totalEl || typeof InvestmentAnalysis === 'undefined') return;
    const tranchesEl = document.getElementById('planner-tranches');
    const horizonEl = document.getElementById('planner-horizon');
    const categoryEl = document.getElementById('planner-category');
    const result = InvestmentAnalysis.tranchePlan({
        amount: totalEl.value,
        tranches: tranchesEl ? tranchesEl.value : 5,
        horizonYears: horizonEl ? horizonEl.value : 7,
        kind: categoryEl ? categoryEl.value : 'equity',
        market: marketEntryAnalysis
    });
    const money = value => `Rs. ${Math.max(0, Math.round(value)).toLocaleString('en-PK')}`;
    const baseEl = document.getElementById('planner-base');
    const todayEl = document.getElementById('planner-today');
    const remainingEl = document.getElementById('planner-remaining');
    const noteEl = document.getElementById('planner-note');
    const confidenceEl = document.getElementById('planner-market-confidence');
    if (baseEl) baseEl.textContent = money(result.base);
    if (todayEl) todayEl.textContent = money(result.today);
    if (remainingEl) remainingEl.textContent = money(result.remaining);
    if (confidenceEl) {
        const confidence = marketEntryAnalysis ? marketEntryAnalysis.confidence : { level: 'Pending', className: 'confidence-low' };
        confidenceEl.textContent = `Market confidence: ${confidence.level}`;
        confidenceEl.className = `analysis-badge ${confidence.className}`;
    }
    if (noteEl) {
        const schedule = result.remainingCount > 0
            ? `Then approximately ${money(result.later)} in each of ${result.remainingCount} remaining tranches.`
            : 'This uses the entire planned amount.';
        const context = marketEntryAnalysis ? ` Market context: ${marketEntryAnalysis.label}.` : '';
        noteEl.textContent = `${schedule}${context}${result.warning ? ` ${result.warning}` : ''}`;
        noteEl.classList.toggle('warning', Boolean(result.warning));
    }
}

async function fetchLivePsxIntraday() {
    const isAndroidWebView = window.location.hostname === 'appassets.androidplatform.net';
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);
    try {
        const res = await fetch(`/api/live-psx?_cb=${Date.now()}`, {
            cache: 'no-store',
            signal: controller.signal
        });
        if (!res.ok) {
            let errDetail = '';
            try {
                const errJson = await safeJson(res);
                if (errJson && (errJson.error_detail || errJson.error)) {
                    errDetail = errJson.error_detail || errJson.error;
                }
            } catch (_) {}
            throw new Error(errDetail || `HTTP ${res.status}`);
        }
        const live = await safeJson(res);
        if (!live || !live.price) {
            throw new Error('empty payload');
        }
        livePsxState = { status: 'live', asOf: live.as_of || '', error: '' };
        psxIndexData = Object.assign({}, psxIndexData || {}, {
            price: live.price,
            direction: live.direction,
            change_points: live.change_points,
            change_percent: live.change_percent,
            as_of: live.as_of,
            kmi30: live.kmi30 || (psxIndexData && psxIndexData.kmi30)
        });
        updateKSE100Card(psxIndexData);
        renderImpliedNavCards();
        setDataFeedStatus(latestMufapSource, latestMufapDate);
        if (fundsData.length) {
            renderDirectoryTable();
        }
        const openModal = document.getElementById('fund-details-modal');
        if (_currentModalFund && openModal && openModal.style.display === 'block') {
            window.showFundDetails(_currentModalFund.fund_name);
        }
    } catch (err) {
        if (isAndroidWebView) {
            const rawMsg = err && err.name === 'AbortError'
                ? 'timeout'
                : (err && err.message ? err.message : 'network error');
            livePsxState = { status: 'error', asOf: '', error: rawMsg };
            renderImpliedNavCards();
        } else {
            livePsxState = { status: 'web', asOf: '', error: '' };
        }
    } finally {
        clearTimeout(timeoutId);
    }
}

function isEquityFund(fund) {
    const cat = String(fund?.category || '').toLowerCase();
    return cat.includes('equity') || cat.includes('index tracker') || cat.includes('exchange traded fund');
}

function formatPctMove(pct) {
    if (!Number.isFinite(pct)) return '0.00';
    return Math.abs(pct) > 0 && Math.abs(pct) < 0.01 ? pct.toFixed(3) : pct.toFixed(2);
}

function parseSignedPercent(rawStr) {
    if (!rawStr) return null;
    const cleaned = String(rawStr).replace(/[%+,]/g, '').trim();
    const val = parseFloat(cleaned);
    return Number.isFinite(val) ? val : null;
}

function computeBenchmarkMovePct(bench) {
    if (!bench) return null;
    const priceNum = parseFloat(String(bench.price || '').replace(/,/g, ''));
    const ptsNum = parseFloat(String(bench.change_points || '').replace(/[,+-]/g, ''));
    const dirSign = bench.direction === '-' ? -1 : 1;
    if (Number.isFinite(priceNum) && Number.isFinite(ptsNum) && priceNum > 0) {
        const signedPts = dirSign * Math.abs(ptsNum);
        const prevClose = priceNum - signedPts;
        if (prevClose > 0) {
            return (signedPts / prevClose) * 100;
        }
    }
    let parsed = parseSignedPercent(bench.change_percent);
    if (parsed !== null && bench.direction === '-' && parsed > 0) {
        parsed = -parsed;
    }
    return parsed;
}

function computeImpliedNavEstimate(fund, psxData) {
    if (!fund || !psxData) return null;
    const officialNav = parseFloat(fund.nav);
    if (!Number.isFinite(officialNav) || officialNav <= 0) return null;

    const useKmi = Boolean(fund.is_shariah) && psxData.kmi30;
    const bench = useKmi ? psxData.kmi30 : psxData;
    const benchLabel = useKmi ? 'KMI-30' : 'KSE-100';
    const benchMovePct = computeBenchmarkMovePct(bench);
    if (benchMovePct === null) return null;

    let beta = 0.90;
    if (fund.fund_name === 'Al Ameen Shariah Stock Fund') beta = 0.92;
    else if (fund.fund_name === 'Alhamra Islamic Stock Fund') beta = 0.95;

    const estChangePct = benchMovePct * beta;
    const impliedNav = officialNav * (1 + estChangePct / 100);
    return {
        officialNav,
        impliedNav,
        estChangeAmt: impliedNav - officialNav,
        estChangePct,
        beta,
        benchmarkLabel: benchLabel,
        benchmarkPrice: bench.price || '--',
        benchmarkMoveStr: `${benchMovePct >= 0 ? '+' : ''}${formatPctMove(benchMovePct)}%`,
        asOf: bench.as_of || psxData.as_of || ''
    };
}

function renderImpliedNavCards() {
    const section = document.getElementById('implied-nav-section');
    const grid = document.getElementById('implied-nav-grid');
    const badge = document.getElementById('implied-nav-kmi-badge');
    if (!section || !grid || !fundsData.length || !psxIndexData) return;

    const targets = [
        { name: 'Al Ameen Shariah Stock Fund', code: 'ASSF', amcShort: 'UBL Funds' },
        { name: 'Alhamra Islamic Stock Fund', code: 'MCB AISF', amcShort: 'MCB Funds' }
    ];

    const cardsHtml = targets.map(t => {
        const fund = fundsData.find(f => f.fund_name === t.name);
        if (!fund) return '';
        const est = computeImpliedNavEstimate(fund, psxIndexData);
        if (!est) return '';
        const sign = est.estChangePct >= 0 ? '+' : '';
        const amtSign = est.estChangeAmt >= 0 ? '+' : '-';
        const color = est.estChangePct >= 0 ? 'var(--accent-green)' : 'var(--accent-red)';
        return `
            <div onclick="window.showFundDetails('${t.name.replace(/'/g, "\\'")}')" style="cursor:pointer; padding: 14px; background: rgba(255,255,255,0.03); border: 1px solid var(--border-color); border-radius: 10px;">
                <div style="display:flex; justify-content:space-between; align-items:center;">
                    <strong style="font-size:0.9rem; color:var(--text-primary);">${t.code}</strong>
                    <span style="font-size:0.78rem; font-weight:700; color:${color};">${sign}${formatPctMove(est.estChangePct)}% (${amtSign}Rs. ${Math.abs(est.estChangeAmt).toFixed(4)})</span>
                </div>
                <div style="font-size:0.72rem; color:var(--text-muted); margin-top:2px;">${t.amcShort} · β ${est.beta}</div>
                <div style="margin-top:8px; font-size:0.68rem; font-weight:700; text-transform:uppercase; letter-spacing:0.04em; color:var(--accent-green);">Est. Today (Implied)</div>
                <div style="font-size:1.2rem; font-weight:800; color:var(--text-primary); margin-top:2px;">Rs. ${est.impliedNav.toFixed(4)}</div>
                <div style="font-size:0.72rem; color:var(--text-secondary); margin-top:4px;">Official Close: Rs. ${est.officialNav.toFixed(4)} (${escapeHtml(fund.validity_date || 'Latest')})</div>
            </div>
        `;
    }).filter(Boolean).join('');

    if (!cardsHtml) {
        section.style.display = 'none';
        return;
    }

    if (badge && psxIndexData.kmi30) {
        const kmiMove = computeBenchmarkMovePct(psxIndexData.kmi30);
        const kmiColor = kmiMove !== null && kmiMove >= 0 ? 'var(--accent-green)' : 'var(--accent-red)';
        const kmiSign = kmiMove !== null && kmiMove >= 0 ? '+' : '';
        const kmiMoveStr = kmiMove !== null ? `${kmiSign}${formatPctMove(kmiMove)}%` : psxIndexData.kmi30.change_percent;
        const kmiAsOf = escapeHtml(psxIndexData.kmi30.as_of || psxIndexData.as_of || '');
        const kmiPrice = escapeHtml(psxIndexData.kmi30.price || '--');
        if (livePsxState.status === 'live') {
            badge.innerHTML = `<span style="color:var(--accent-green);">● Live PSX</span> · KMI-30: <span style="color:${kmiColor};">${kmiPrice} (${escapeHtml(kmiMoveStr)})</span> · ${kmiAsOf}`;
        } else if (livePsxState.status === 'error') {
            badge.innerHTML = `<span style="color:var(--accent-gold);">⚠ Live PSX failed (${escapeHtml(livePsxState.error)})</span> · Cached KMI-30: <span style="color:${kmiColor};">${kmiPrice} (${escapeHtml(kmiMoveStr)})</span> (${kmiAsOf}) · <a href="#" onclick="event.preventDefault(); refreshAllData();" style="color:var(--accent-cyan);">Retry ↻</a>`;
        } else {
            badge.innerHTML = `KMI-30: <span style="color:${kmiColor};">${kmiPrice} (${escapeHtml(kmiMoveStr)})</span> · ${kmiAsOf}`;
        }
    }

    grid.innerHTML = cardsHtml;
    section.style.display = 'block';
}

function updateKSE100Card(psxData) {
    if (!psxData) return;
    const priceEl = document.getElementById('kse100-price');
    const changeEl = document.getElementById('kse100-change');
    if (priceEl && changeEl) {
        priceEl.innerText = psxData.price;
        const color = psxData.direction === '+' ? 'var(--accent-green)' : 'var(--accent-red)';
        const arrow = psxData.direction === '+' ? '<i class="fa-solid fa-arrow-trend-up"></i>' : '<i class="fa-solid fa-arrow-trend-down"></i>';
        changeEl.innerHTML = `<span style="color:${color}; font-weight:700;">${arrow} ${psxData.direction}${psxData.change_points} (${psxData.change_percent})</span> <span style="color:var(--text-muted); font-size:0.68rem; margin-left:6px;">As of ${psxData.as_of}</span>`;
    }

    // --- Evidence-based market entry context ---
    const banner = document.getElementById('invest-signal-banner');
    if (!banner) return;
    const kseValEl  = document.getElementById('invest-signal-kse-val');
    const iconEl    = document.getElementById('invest-signal-icon');
    const verdictEl = document.getElementById('invest-signal-verdict');
    const subEl     = document.getElementById('invest-signal-sub');
    const tipEl     = document.getElementById('invest-signal-tip');

    const currentDate = InvestmentAnalysis.isoDate(psxData.as_of) || new Date().toISOString().slice(0, 10);
    marketEntryAnalysis = InvestmentAnalysis.analyseMarket(psxData.history || [], {
        date: currentDate,
        price: psxData.price
    });
    const icon = marketEntryAnalysis.drawdown != null && marketEntryAnalysis.drawdown <= -8 ? '📉' : '📊';
    banner.className = `invest-signal-banner ${marketEntryAnalysis.className}`;
    if (iconEl) iconEl.textContent = icon;
    if (verdictEl) verdictEl.textContent = marketEntryAnalysis.label;
    if (subEl) subEl.textContent = marketEntryAnalysis.detail;
    if (kseValEl) {
        kseValEl.textContent = marketEntryAnalysis.drawdown == null ? 'N/A' : `${marketEntryAnalysis.drawdown.toFixed(2)}%`;
        kseValEl.style.color = marketEntryAnalysis.drawdown != null && marketEntryAnalysis.drawdown <= -4 ? 'var(--accent-green)' : 'var(--text-primary)';
    }
    if (tipEl) {
        const start = marketEntryAnalysis.series.length ? marketEntryAnalysis.series[0].date : 'unknown date';
        tipEl.textContent = `${marketEntryAnalysis.count} sessions since ${start} • Confidence: ${marketEntryAnalysis.confidence.level}`;
    }
    banner.style.display = 'flex';
    updateTranchePlanner();
    renderImpliedNavCards();

    // Populate KSE-100 7-Day Performance Trend
    const historyListEl = document.getElementById('kse100-weekly-list');
    const weeklyReturnEl = document.getElementById('kse100-weekly-return');
    
    function formatIndexDate(dateStr) {
        const parts = dateStr.split('-');
        if (parts.length !== 3) return dateStr;
        const day = parts[2];
        const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
        const monthIdx = parseInt(parts[1], 10) - 1;
        const month = months[monthIdx] || '';
        return `${day} ${month}`;
    }

    if (historyListEl && psxData.history && psxData.history.length > 0) {
        historyListEl.innerHTML = '';
        const history = psxData.history;
        const cardHtmls = [];
        
        for (let i = 0; i < Math.min(history.length - 1, 7); i++) {
            const todayVal = history[i].price;
            const yesterdayVal = history[i+1].price;
            const diffPct = ((todayVal / yesterdayVal) - 1) * 100;
            
            const sign = diffPct > 0 ? '+' : '';
            const colorClass = diffPct < 0 ? 'negative' : (diffPct > 0 ? 'positive' : '');
            const formattedDate = formatIndexDate(history[i].date);
            const formattedPrice = (todayVal / 1000).toFixed(1) + 'K';
            
            const card = document.createElement('div');
            card.className = 'psx-day-card';
            card.innerHTML = `
                <div class="day-date">${formattedDate}</div>
                <div class="day-price" title="${todayVal.toLocaleString()}">${formattedPrice}</div>
                <div class="day-change ${colorClass}">${sign}${diffPct.toFixed(2)}%</div>
            `;
            cardHtmls.push(card);
        }
        
        cardHtmls.forEach(c => historyListEl.appendChild(c));
        
        const lastIdx = Math.min(history.length - 1, 7);
        const startVal = history[lastIdx].price;
        const endVal = history[0].price;
        const weeklyReturn = ((endVal / startVal) - 1) * 100;
        
        if (weeklyReturnEl) {
            const sign = weeklyReturn > 0 ? '+' : '';
            const colorClass = weeklyReturn < 0 ? 'var(--accent-red)' : 'var(--accent-green)';
            weeklyReturnEl.innerHTML = `1-Week Return: <span style="color:${colorClass}; font-weight: 700;">${sign}${weeklyReturn.toFixed(2)}%</span>`;
        }
    }
}


function renderPSXMovers(perfData) {
    if (!perfData) return;
    
    const categories = ['active', 'gainers', 'losers'];
    categories.forEach(cat => {
        const listEl = document.getElementById(`psx-${cat}-list`);
        if (!listEl) return;
        
        listEl.innerHTML = '';
        const items = perfData[cat] || [];
        
        if (items.length === 0) {
            listEl.innerHTML = '<p style="color:var(--text-muted); font-size:0.8rem; font-style:italic; padding: 10px 0;">No active trading data available</p>';
            return;
        }
        
        items.forEach(item => {
            const card = document.createElement('div');
            card.className = 'mini-fund-card';
            card.style.cursor = 'default';
            
            const isPos = item.direction === '+';
            const isNeg = item.direction === '-';
            const color = isPos ? 'var(--accent-green)' : (isNeg ? 'var(--accent-red)' : 'var(--text-muted)');
            const sign = isPos ? '+' : '';
            
            card.innerHTML = `
                <div class="m-fund-info" style="max-width: 65%;">
                    <h4 style="margin:0 0 2px 0; font-size:0.85rem; font-weight:700; color:var(--text-primary);">${item.symbol}</h4>
                    <span style="font-size:0.7rem; color:var(--text-muted); display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="${item.name}">${item.name}</span>
                </div>
                <div class="m-fund-stats" style="text-align:right;">
                    <div style="font-weight:700; font-size:0.85rem; color:var(--text-primary);">Rs. ${item.price}</div>
                    <div style="font-size:0.7rem; font-weight:700; color:${color};">${sign}${item.change} (${item.percent})</div>
                    ${cat === 'active' ? `<div style="font-size:0.6rem; color:var(--text-muted); margin-top:2px;">Vol: ${parseFloat(item.volume.replace(/,/g, '')).toLocaleString()}</div>` : ''}
                </div>
            `;
            listEl.appendChild(card);
        });
    });
}

// ==========================================================================
// MY INVESTMENTS — P&L TRACKER
// ==========================================================================
function loadInvestmentsFromStorage() {
    try {
        const stored = localStorage.getItem('pakfund_investments');
        if (stored) {
            investmentEntries = JSON.parse(stored);
            renderInvestmentsTable();
        }
    } catch (e) {
        investmentEntries = [];
    }
}

function saveInvestmentsToStorage() {
    localStorage.setItem('pakfund_investments', JSON.stringify(investmentEntries));
}

function addInvestmentEntry() {
    const fundSelect = document.getElementById('inv-fund-select');
    const dateInput = document.getElementById('inv-date');
    const amountInput = document.getElementById('inv-amount');
    const unitsInput = document.getElementById('inv-units');

    const fundName = fundSelect.value;
    const date = dateInput.value;
    const amount = parseFloat(amountInput.value);
    const unitsManual = parseFloat(unitsInput.value);

    if (!fundName || !date || !amount || amount <= 0) {
        alert('Please select a fund, a date, and a valid investment amount.');
        return;
    }

    const fund = fundsData.find(f => f.fund_name === fundName);
    const currentNav = fund ? parseFloat(fund.nav) : null;
    const units = (unitsManual > 0) ? unitsManual : (currentNav ? amount / currentNav : null);

    investmentEntries.push({ id: Date.now(), fund_name: fundName, date, amount_invested: amount, units });
    saveInvestmentsToStorage();
    renderInvestmentsTable();

    fundSelect.value = '';
    dateInput.value = '';
    amountInput.value = '';
    if (unitsInput) unitsInput.value = '';
}

function renderInvestmentsTable() {
    const tbody = document.getElementById('investments-tbody');
    const summaryBar = document.getElementById('investment-summary-bar');
    if (!tbody) return;

    if (investmentEntries.length === 0) {
        tbody.innerHTML = '<tr><td colspan="10" style="text-align:center; color:var(--text-muted); padding:24px; font-style:italic;">No investment entries yet. Log your first entry above.</td></tr>';
        if (summaryBar) summaryBar.style.display = 'none';
        return;
    }

    const today = new Date();
    let totalInvested = 0, totalCurrentValue = 0;
    let rows = '';

    investmentEntries.forEach(entry => {
        const fund = fundsData.find(f => f.fund_name === entry.fund_name);
        const currentNav = fund ? parseFloat(fund.nav) : null;
        const units = entry.units;
        const currentValue = (currentNav && units) ? currentNav * units : null;
        const pnl = currentValue !== null ? currentValue - entry.amount_invested : null;
        const returnPct = pnl !== null ? (pnl / entry.amount_invested) * 100 : null;
        const daysHeld = Math.floor((today - new Date(entry.date)) / 86400000);

        totalInvested += entry.amount_invested;
        if (currentValue !== null) totalCurrentValue += currentValue;

        const pnlClass = pnl === null ? '' : (pnl >= 0 ? 'pnl-positive' : 'pnl-negative');
        const sign = pnl !== null && pnl > 0 ? '+' : '';
        const fmt = n => n.toLocaleString('en-PK', { maximumFractionDigits: 0 });

        rows += `<tr>
            <td style="font-weight:600; max-width:180px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${entry.fund_name}">${entry.fund_name}</td>
            <td>${entry.date}</td>
            <td>Rs. ${fmt(entry.amount_invested)}</td>
            <td>${units ? units.toLocaleString('en-PK', {minimumFractionDigits:3, maximumFractionDigits:3}) : 'N/A'}</td>
            <td>${currentNav ? 'Rs. ' + currentNav.toFixed(4) : 'N/A'}</td>
            <td>${currentValue ? 'Rs. ' + fmt(currentValue) : 'N/A'}</td>
            <td class="${pnlClass}">${pnl !== null ? sign + 'Rs. ' + fmt(Math.abs(pnl)) : 'N/A'}</td>
            <td class="${pnlClass}">${returnPct !== null ? sign + returnPct.toFixed(2) + '%' : 'N/A'}</td>
            <td>${daysHeld}d</td>
            <td><button class="inv-delete-btn" onclick="deleteInvestmentEntry(${entry.id})" title="Remove"><i class="fa-solid fa-trash-can"></i></button></td>
        </tr>`;
    });

    tbody.innerHTML = rows;

    const totalPnl = totalCurrentValue - totalInvested;
    const pnlClass = totalPnl >= 0 ? 'pnl-positive' : 'pnl-negative';
    const sign = totalPnl >= 0 ? '+' : '';
    const fmt = n => n.toLocaleString('en-PK', { maximumFractionDigits: 0 });

    document.getElementById('investments-total-invested').textContent = 'Rs. ' + fmt(totalInvested);
    document.getElementById('investments-current-value').textContent = totalCurrentValue > 0 ? 'Rs. ' + fmt(totalCurrentValue) : 'N/A';
    const pnlEl = document.getElementById('investments-total-pnl');
    pnlEl.textContent = totalCurrentValue > 0 ? sign + 'Rs. ' + fmt(Math.abs(totalPnl)) : 'N/A';
    pnlEl.className = 'inv-s-value ' + (totalCurrentValue > 0 ? pnlClass : '');
    if (summaryBar) summaryBar.style.display = 'flex';
}

window.deleteInvestmentEntry = function(id) {
    investmentEntries = investmentEntries.filter(e => e.id !== id);
    saveInvestmentsToStorage();
    renderInvestmentsTable();
};
