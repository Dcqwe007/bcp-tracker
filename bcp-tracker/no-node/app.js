(function () {
  'use strict';

  const STORAGE_KEY = 'bcp_readiness_sites_v2';
  const SCHEDULE_STORAGE_KEY = 'bcp_monitoring_entries_v1';
  const THEME_KEY = 'bcp_readiness_theme_v2';
  const API_URL = 'api/sites.php';
  const SCHEDULE_API_URL = 'api/schedules.php';
  const clusters = ['Noel', 'Bel', 'VisMin', 'AJ'];
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const monthNumbers = Object.fromEntries(months.map((month, index) => [month, index + 1]));
  const siteCsvHeaders = ['Cluster', 'Site', 'Address', 'Network_Status', 'Network_Month', 'Network_Date', 'Network_CRQ', 'Network_Remarks', 'Server_Status', 'Server_Month', 'Server_Date', 'Server_CRQ', 'Server_Remarks', 'Overall_Readiness'];
  const siteCsvTemplateHeaders = ['Year', ...siteCsvHeaders];
  const monitoringCategories = ['CRQ Monitoring', 'Network BCP', 'Server BCP', 'General Monitoring', 'Other'];
  const monitoringStatuses = ['Planned', 'In Progress', 'Completed'];
  const calendarSiteStatuses = ['Planned', 'In Progress', 'Completed', 'Not Ready'];
  const defaultYear = String(new Date().getFullYear());
  const today = new Date();
  const views = [
    ['analytics', 'Overview & Charts'],
    ['matrix', 'All Sites'],
    ['calendar', 'Calendar'],
    ['kanban', 'Status Board'],
    ['timeline', 'Timeline'],
    ['mop', 'Scope & Test']
  ];
  const app = document.getElementById('app');
  let databaseState = window.location.protocol === 'file:' ? 'browser' : 'connecting';
  let storageMode = 'browser';
  let sites = readSites();
  let scheduleEntries = readScheduleEntries();
  let dark = readTheme();
  let currentView = 'analytics';
  let filters = { search: '', cluster: 'All', track: 'Both', status: 'All', asOfMonth: 'All', year: defaultYear };
  let layoutMode = 'cards';
  let sortBy = 'cluster';
  let sortDirection = 1;
  let editingSite = null;
  let editingScheduleEntry = null;
  let addingCalendarSite = false;
  let schedulingDate = null;
  let selectedDate = `${defaultYear}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  let calendarMonth = today.getMonth();
  let toastTimer;
  let toastMessage = '';
  let saveQueue = Promise.resolve();

  function readSites() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
        throw new Error('Saved site data is not a list.');
      }
    } catch (error) {
      console.error('Unable to load saved site data:', error);
    }
    return window.initialSitesData.map((site) => ({ ...site }));
  }

  function readScheduleEntries() {
    try {
      const saved = localStorage.getItem(SCHEDULE_STORAGE_KEY);
      if (!saved) return [];
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) return parsed;
      throw new Error('Saved monitoring data is not a list.');
    } catch (error) {
      console.error('Unable to load saved monitoring data:', error);
      return [];
    }
  }

  function readTheme() {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      return saved === null ? window.matchMedia('(prefers-color-scheme: dark)').matches : saved === 'dark';
    } catch (error) {
      console.error('Unable to load saved theme:', error);
      return false;
    }
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
  }

  async function requestDatabase(url, options) {
    const response = await fetch(url, options);
    if (response.status === 401 && window.location.protocol !== 'file:') {
      window.location.replace('login.php');
      throw new Error('Your sign-in session expired. Please sign in again.');
    }
    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      throw new Error('The XAMPP API returned an invalid response.');
    }
    if (!response.ok || !payload.ok) {
      throw new Error(payload.error || `XAMPP request failed (${response.status}).`);
    }
    return payload;
  }

  function writeDatabaseSites(updated) {
    return requestDatabase(API_URL, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ sites: updated })
    });
  }

  async function saveSites(updated) {
    if (databaseState === 'connecting') {
      showToast('Wait for the XAMPP database connection to finish.');
      return false;
    }

    const previous = sites;
    sites = updated;
    render();

    if (storageMode === 'database') {
      const write = saveQueue.then(() => writeDatabaseSites(updated));
      saveQueue = write.catch(() => undefined);
      try {
        await write;
        databaseState = 'connected';
      } catch (error) {
        console.error('Unable to save site data to XAMPP:', error);
        if (sites === updated) sites = previous;
        databaseState = 'offline';
        render();
        showToast('XAMPP save failed. Changes were reverted; check Apache, MySQL, and the database setup.');
        return false;
      }
    } else {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(sites));
      } catch (error) {
        console.error('Unable to save site data:', error);
        if (sites === updated) sites = previous;
        render();
        showToast('Could not save changes in this browser. Check storage permissions.');
        return false;
      }
    }

    try {
      if ('BroadcastChannel' in window) {
        const channel = new BroadcastChannel('bcp_realtime_sync_channel');
        channel.postMessage({ type: 'SITES_UPDATED', payload: sites });
        channel.close();
      }
    } catch (error) {
      console.error('Unable to sync site changes:', error);
    }
    render();
    return true;
  }

  async function saveScheduleEntry(entry) {
    if (databaseState === 'connecting') {
      showToast('Wait for the XAMPP database connection to finish.');
      return false;
    }

    const previous = scheduleEntries;
    const exists = previous.some((item) => item.id === entry.id);
    const updated = exists
      ? previous.map((item) => item.id === entry.id ? entry : item)
      : [...previous, entry];
    scheduleEntries = updated;
    render();

    if (storageMode === 'database') {
      try {
        const response = await requestDatabase(SCHEDULE_API_URL, {
          method: exists ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify(entry)
        });
        if (!response.entry) throw new Error('The XAMPP API did not return the saved monitoring item.');
        scheduleEntries = updated.map((item) => item.id === response.entry.id ? response.entry : item);
        databaseState = 'connected';
      } catch (error) {
        console.error('Unable to save monitoring data to XAMPP:', error);
        if (scheduleEntries === updated) scheduleEntries = previous;
        databaseState = 'offline';
        render();
        showToast('XAMPP save failed. The monitoring item was reverted; check Apache, MySQL, and the database setup.');
        return false;
      }
    } else {
      try {
        localStorage.setItem(SCHEDULE_STORAGE_KEY, JSON.stringify(scheduleEntries));
      } catch (error) {
        console.error('Unable to save monitoring data:', error);
        if (scheduleEntries === updated) scheduleEntries = previous;
        render();
        showToast('Could not save the monitoring item in this browser. Check storage permissions.');
        return false;
      }
    }

    try {
      if ('BroadcastChannel' in window) {
        const channel = new BroadcastChannel('bcp_realtime_sync_channel');
        channel.postMessage({ type: 'SCHEDULES_UPDATED', payload: scheduleEntries });
        channel.close();
      }
    } catch (error) {
      console.error('Unable to sync monitoring data:', error);
    }
    render();
    return true;
  }

  async function deleteScheduleEntry(id) {
    const previous = scheduleEntries;
    const updated = previous.filter((entry) => entry.id !== id);
    if (updated.length === previous.length) return false;
    scheduleEntries = updated;
    render();

    if (storageMode === 'database') {
      try {
        await requestDatabase(SCHEDULE_API_URL, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({ id })
        });
        databaseState = 'connected';
      } catch (error) {
        console.error('Unable to delete monitoring data from XAMPP:', error);
        if (scheduleEntries === updated) scheduleEntries = previous;
        databaseState = 'offline';
        render();
        showToast('XAMPP delete failed. The monitoring item was restored; check Apache, MySQL, and the database setup.');
        return false;
      }
    } else {
      try {
        localStorage.setItem(SCHEDULE_STORAGE_KEY, JSON.stringify(scheduleEntries));
      } catch (error) {
        console.error('Unable to delete monitoring data:', error);
        if (scheduleEntries === updated) scheduleEntries = previous;
        render();
        showToast('Could not delete the monitoring item in this browser. Check storage permissions.');
        return false;
      }
    }

    try {
      if ('BroadcastChannel' in window) {
        const channel = new BroadcastChannel('bcp_realtime_sync_channel');
        channel.postMessage({ type: 'SCHEDULES_UPDATED', payload: scheduleEntries });
        channel.close();
      }
    } catch (error) {
      console.error('Unable to sync monitoring data:', error);
    }
    render();
    return true;
  }

  async function connectToDatabase() {
    if (window.location.protocol === 'file:') return;

    try {
      const response = await requestDatabase(API_URL, {
        headers: { 'Accept': 'application/json' }
      });
      if (!Array.isArray(response.sites)) {
        throw new Error('The XAMPP API did not return a sites list.');
      }

      if (response.sites.length === 0) {
        sites = window.initialSitesData.map((site) => ({ ...site }));
        await writeDatabaseSites(sites);
      } else {
        sites = response.sites;
      }

      const schedulesResponse = await requestDatabase(SCHEDULE_API_URL, {
        headers: { 'Accept': 'application/json' }
      });
      if (!Array.isArray(schedulesResponse.entries)) {
        throw new Error('The XAMPP API did not return a monitoring items list.');
      }
      scheduleEntries = schedulesResponse.entries;
      storageMode = 'database';
      databaseState = 'connected';
      render();
      showToast('Connected to XAMPP MySQL.');
    } catch (error) {
      console.error('Unable to connect to XAMPP:', error);
      storageMode = 'browser';
      databaseState = 'offline';
      render();
      showToast('XAMPP is not connected. Check Apache/MySQL, api/config.php, and import api/schema.sql.');
    }
  }

  function showToast(message) {
    toastMessage = message;
    renderToast();
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toastMessage = '';
      renderToast();
    }, 3200);
  }

  function renderToast() {
    const old = document.querySelector('.toast');
    if (old) old.remove();
    if (!toastMessage) return;
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = toastMessage;
    document.body.appendChild(toast);
  }

  function overallStatus(site) {
    if (site.networkStatus === 'Completed' && site.serverStatus === 'Completed') return 'Fully Completed';
    if (site.networkStatus === 'Not Started' && site.serverStatus === 'Not Started') return 'Not Started';
    const notStartedStatuses = ['Not Ready', 'Not Started'];
    if (notStartedStatuses.includes(site.networkStatus) && notStartedStatuses.includes(site.serverStatus)) return 'Not Ready';
    return 'Partially Completed';
  }

  function dateIsInYear(date, year) {
    return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && date.slice(0, 4) === year;
  }

  function isValidDateInYear(date, year) {
    if (!dateIsInYear(date, year)) return false;
    const [yearNumber, monthNumber, dayNumber] = date.split('-').map(Number);
    return monthNumber >= 1 && monthNumber <= 12
      && dayNumber >= 1 && dayNumber <= new Date(yearNumber, monthNumber, 0).getDate();
  }

  function getYearOptions() {
    const years = new Set([defaultYear, String(Number(defaultYear) + 1)]);
    sites.forEach((site) => [site.networkDate, site.serverDate].forEach((date) => {
      const match = typeof date === 'string' && date.match(/^(\d{4})-\d{2}-\d{2}$/);
      if (match) years.add(match[1]);
    }));
    scheduleEntries.forEach((entry) => {
      const match = typeof entry.scheduledDate === 'string' && entry.scheduledDate.match(/^(\d{4})-\d{2}-\d{2}$/);
      if (match) years.add(match[1]);
    });
    return Array.from(years).sort();
  }

  function getFilteredSites() {
    const maxMonth = filters.asOfMonth === 'All' ? Infinity : (monthNumbers[filters.asOfMonth] || 12);
    const query = filters.search.trim().toLowerCase();
    return sites.filter((site) => {
      if (filters.cluster !== 'All' && site.cluster !== filters.cluster) return false;
      const datesForTrack = filters.track === 'Network'
        ? [site.networkDate]
        : (filters.track === 'Server' ? [site.serverDate] : [site.networkDate, site.serverDate]);
      if (!datesForTrack.some((date) => dateIsInYear(date, filters.year))) return false;
      if (query) {
        const text = [site.site, site.address, site.networkCRQ, site.serverCRQ, site.networkRemarks, site.serverRemarks].join(' ').toLowerCase();
        if (!text.includes(query)) return false;
      }
      if (filters.status !== 'All') {
        if (filters.track === 'Network' && site.networkStatus !== filters.status) return false;
        if (filters.track === 'Server' && site.serverStatus !== filters.status) return false;
        if (filters.track === 'Both') {
          if (filters.status === 'Completed' && (site.networkStatus !== 'Completed' || site.serverStatus !== 'Completed')) return false;
          if (filters.status === 'In Progress' && site.networkStatus !== 'In Progress' && site.serverStatus !== 'In Progress') return false;
          if (filters.status === 'Not Started' && site.networkStatus !== 'Not Started' && site.serverStatus !== 'Not Started') return false;
          if (filters.status === 'Not Ready' && site.networkStatus !== 'Not Ready' && site.serverStatus !== 'Not Ready') return false;
        }
      }
      if (maxMonth !== Infinity) {
        const netMonth = dateIsInYear(site.networkDate, filters.year)
          ? (site.networkMonthNum || monthNumbers[site.networkMonth] || Number(site.networkDate.slice(5, 7)))
          : null;
        const srvMonth = dateIsInYear(site.serverDate, filters.year)
          ? (site.serverMonthNum || monthNumbers[site.serverMonth] || Number(site.serverDate.slice(5, 7)))
          : null;
        if (filters.track === 'Network' && netMonth > maxMonth) return false;
        if (filters.track === 'Server' && srvMonth > maxMonth) return false;
        if (filters.track === 'Both') {
          const trackMonths = [netMonth, srvMonth].filter((month) => month !== null);
          if (trackMonths.every((month) => month > maxMonth)) return false;
        }
      }
      return true;
    });
  }

  function calculateMetrics(list) {
    const total = list.length;
    const netCompleted = list.filter((site) => site.networkStatus === 'Completed').length;
    const netInProgress = list.filter((site) => site.networkStatus === 'In Progress').length;
    const netNotStarted = list.filter((site) => site.networkStatus === 'Not Started').length;
    const netNotReady = list.filter((site) => site.networkStatus === 'Not Ready').length;
    const srvCompleted = list.filter((site) => site.serverStatus === 'Completed').length;
    const srvInProgress = list.filter((site) => site.serverStatus === 'In Progress').length;
    const srvNotStarted = list.filter((site) => site.serverStatus === 'Not Started').length;
    const srvNotReady = list.filter((site) => site.serverStatus === 'Not Ready').length;
    const fullyCompleted = list.filter((site) => overallStatus(site) === 'Fully Completed').length;
    const notStarted = list.filter((site) => overallStatus(site) === 'Not Started').length;
    const notReady = list.filter((site) => overallStatus(site) === 'Not Ready').length;
    const percent = (completed) => total ? Math.round(completed / total * 1000) / 10 : 0;
    return {
      total, netCompleted, netInProgress, netNotStarted, netNotReady, srvCompleted, srvInProgress, srvNotStarted, srvNotReady,
      fullyCompleted, notStarted, notReady, partiallyCompleted: total - fullyCompleted - notStarted - notReady,
      netPercent: percent(netCompleted), srvPercent: percent(srvCompleted)
    };
  }

  function metricCard(label, value, sub, progress, action) {
    return `<button class="metric" data-action="${action}">
      <div class="metric-label">${label}</div><div class="metric-value">${value}</div>
      ${progress === null ? '' : `<div class="progress"><span style="width:${progress}%"></span></div>`}
      <div class="metric-sub">${sub}</div></button>`;
  }

  function renderHeader() {
    const search = `<input class="search" id="searchBox" placeholder="Find site, CRQ, city..." value="${escapeHtml(filters.search)}" aria-label="Search sites">`;
    const nav = views.map(([id, label]) => `<button class="${currentView === id ? 'active' : ''}" data-action="view" data-view="${id}">${label}</button>`).join('');
    const mobileNav = views.map(([id, label]) => `<button class="${currentView === id ? 'active' : ''}" data-action="view" data-view="${id}">${label}</button>`).join('');
    const signOut = window.location.protocol === 'file:' ? '' : '<button class="button quiet" data-action="logout" title="Sign out" aria-label="Sign out"><span class="wide-label">Sign out</span><span class="compact-label" aria-hidden="true">↪</span></button>';
    const connectionLabel = databaseState === 'connected' ? 'XAMPP · Connected' :
      databaseState === 'connecting' ? 'XAMPP · Connecting' :
        databaseState === 'offline' ? 'XAMPP · Offline' : 'Browser only · not XAMPP';
    const connectionTitle = databaseState === 'browser'
      ? 'This local file stores data only in this browser; it is not connected to the XAMPP database.'
      : '';
    return `<header class="topbar"><div class="top-inner">
      <div class="top-row">
        <div class="brand"><img class="brand-logo" src="assets/concentrix-logo.png" alt="Concentrix logo"><div><h1>PH BCP Site Tracker <span class="brand-badge">${sites.length} Sites</span></h1><p>Server &amp; Network Business Continuity Readiness</p><span class="connection-pill ${databaseState}" title="${connectionTitle}">${connectionLabel}</span></div></div>
        <nav class="nav" aria-label="Dashboard views">${nav}</nav>
        <div class="actions">${search}
          <button class="button primary" data-action="import"><span class="wide-label">Import CSV</span> ⤒</button>
          <button class="button quiet" data-action="template" title="Download the bulk site import template" aria-label="Download CSV template"><span class="wide-label">Template</span> ⇩</button>
          <button class="button quiet" data-action="export" title="Export CSV">↓</button>
          <button class="button quiet" data-action="reset" title="Reset baseline">↺</button>
          ${signOut}
          <button class="button quiet" data-action="theme" title="Toggle color theme">${dark ? '☀' : '☾'}</button>
        </div>
      </div>
      <nav class="mobile-nav" aria-label="Dashboard views">${mobileNav}</nav>
      <input id="csvInput" class="hidden" type="file" accept=".csv,text/csv">
    </div></header>`;
  }

  function renderMetrics(list, metrics) {
    return `<section class="metrics" aria-label="Summary metrics">
      ${metricCard('Total Monitored', metrics.total, '4 clusters · Noel, Bel, VisMin, AJ', null, 'metric-all')}
      ${metricCard('Network BCP', `${metrics.netPercent}%`, `${metrics.netCompleted} completed · ${metrics.netInProgress} active · ${metrics.netNotStarted} not started · ${metrics.netNotReady} not ready`, metrics.netPercent, 'metric-network')}
      ${metricCard('Server BCP', `${metrics.srvPercent}%`, `${metrics.srvCompleted} completed · ${metrics.srvInProgress} active · ${metrics.srvNotStarted} not started · ${metrics.srvNotReady} not ready`, metrics.srvPercent, 'metric-server')}
      ${metricCard('Fully Signed Off', `${metrics.fullyCompleted}`, `of ${metrics.total} sites ready in both tracks`, metrics.total ? metrics.fullyCompleted / metrics.total * 100 : 0, 'metric-completed')}
    </section>`;
  }

  function renderFilters(list) {
    const clusterButtons = ['All', ...clusters].map((cluster) =>
      `<button class="pill ${cluster === 'All' ? '' : `cluster-${cluster}`} ${filters.cluster === cluster ? 'active' : ''}" data-action="cluster" data-value="${cluster}">${cluster === 'All' ? 'All Clusters' : cluster}<small>${cluster === 'All' ? sites.length : sites.filter((site) => site.cluster === cluster).length}</small></button>`
    ).join('');
    const monthsOptions = ['All', ...months].map((month) =>
      `<option value="${month}" ${filters.asOfMonth === month ? 'selected' : ''}>${month === 'All' ? 'All Months' : `As of ${month} ${filters.year}`}</option>`
    ).join('');
    const yearOptions = getYearOptions().map((year) =>
      `<option value="${year}" ${filters.year === year ? 'selected' : ''}>${year}</option>`
    ).join('');
    return `<section class="panel filters" aria-label="Site filters">
      <div class="filter-row"><div class="pill-row"><span class="metric-label">Cluster</span>${clusterButtons}</div>
      <div class="quick-row">
        <button class="pill quick ${filters.status === 'All' && filters.track === 'Both' ? 'active' : ''}" data-action="quick-all">All Sites</button>
        <span class="metric-label">Year</span>
        <select class="select year-select" id="yearFilter" aria-label="Year">${yearOptions}</select>
        <button class="pill quick ${filters.status === 'In Progress' ? 'active' : ''}" data-action="quick-active">Active Failovers</button>
        <button class="pill quick ${filters.status === 'Completed' ? 'active' : ''}" data-action="quick-completed">Fully Signed Off</button>
      </div></div>
      <div class="filter-row"><div class="select-row">
        <select class="select" id="trackFilter" aria-label="Track"><option value="Both">Both Net &amp; Server</option><option value="Network">Network BCP only</option><option value="Server">Server BCP only</option></select>
        <select class="select" id="monthFilter" aria-label="Progression month">${monthsOptions}</select>
        <select class="select" id="statusFilter" aria-label="Status">
          <option value="All">All statuses</option><option>Completed</option><option>In Progress</option><option>Not Started</option><option>Not Ready</option>
        </select>
        <button class="button quiet ${filters.cluster === 'All' && filters.track === 'Both' && filters.status === 'All' && filters.asOfMonth === 'All' && filters.year === defaultYear && !filters.search ? 'hidden' : ''}" data-action="clear">Clear filters</button>
      </div><div class="counter">Showing <strong>${list.length}</strong> of ${sites.length} sites</div></div>
    </section>`;
  }

  function renderOverview(list, metrics) {
    const clusterRows = clusters.map((cluster) => {
      const rows = list.filter((site) => site.cluster === cluster);
      const net = rows.filter((site) => site.networkStatus === 'Completed').length;
      const srv = rows.filter((site) => site.serverStatus === 'Completed').length;
      const denominator = rows.length || 1;
      return `<div class="cluster-line"><div class="cluster-name ${cluster}">${cluster}<small class="metric-sub"> · ${rows.length}</small></div>
        <div class="dual-bars"><div class="bar-line"><span style="width:${net / denominator * 100}%"></span></div><div class="bar-line server"><span style="width:${srv / denominator * 100}%"></span></div></div>
        <div class="cluster-numbers">Net ${net} · Srv ${srv}</div></div>`;
    }).join('');
    const monthlyBars = months.map((month, index) => {
      const m = index + 1;
      const netCount = list.filter((site) => site.networkStatus === 'Completed' && dateIsInYear(site.networkDate, filters.year) && (site.networkMonthNum || monthNumbers[site.networkMonth] || Number(site.networkDate.slice(5, 7))) <= m).length;
      const srvCount = list.filter((site) => site.serverStatus === 'Completed' && dateIsInYear(site.serverDate, filters.year) && (site.serverMonthNum || monthNumbers[site.serverMonth] || Number(site.serverDate.slice(5, 7))) <= m).length;
      const denominator = list.length || 1;
      return `<div class="month-col" title="${month}: Network ${netCount}, Server ${srvCount}"><span class="net" style="height:${netCount / denominator * 100}%"></span><span class="srv" style="height:${srvCount / denominator * 100}%"></span></div>`;
    }).join('');
    const monthLabels = months.map((month) => `<span>${month.slice(0, 3)}</span>`).join('');
    const priority = list.filter((site) => site.serverStatus !== 'Completed').slice(0, 5);
    const snapshotCalendar = renderSnapshotCalendar(list);
    return `<div class="overview-grid">
      <section class="panel"><div class="section-heading"><div><h2>Cluster Readiness</h2><p>Completed sites by cluster · Network and Server</p></div></div>
        <div class="legend"><span><i style="background:var(--sky)"></i>Network</span><span><i style="background:var(--accent)"></i>Server</span></div><div class="cluster-list">${clusterRows}</div></section>
      <section class="panel"><div class="section-heading"><div><h2>Monthly Progression</h2><p>Cumulative completed sites from January to December ${filters.year}</p></div></div>
        <div class="month-chart">${monthlyBars}</div><div class="month-labels">${monthLabels}</div>
        <div class="legend"><span><i style="background:var(--sky)"></i>Network</span><span><i style="background:var(--accent)"></i>Server</span></div></section>
      ${snapshotCalendar}
      <section class="panel"><div class="section-heading"><div><h2>Server Action Queue</h2><p>Sites with remaining server work</p></div></div>
        ${priority.length ? `<div class="table-wrap"><table><thead><tr><th>Site</th><th>Cluster</th><th>Server status</th></tr></thead><tbody>${priority.map((site) => `<tr data-action="edit" data-id="${escapeHtml(site.id)}"><td>${escapeHtml(site.site)}</td><td>${escapeHtml(site.cluster)}</td><td>${statusTag(site.serverStatus)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">No sites in the server action queue.</div>'}</section>
    </div>`;
  }

  function statusTag(status) {
    return `<span class="status ${status.replace(' ', '-')}">${escapeHtml(status)}</span>`;
  }

  function readinessTag(site) {
    const status = overallStatus(site);
    return status === 'Fully Completed' ? '<span class="tag success">Fully Ready</span>' :
      status === 'Not Ready' ? '<span class="tag not-ready">Not Ready</span>' :
      status === 'Not Started' ? '<span class="tag neutral">Not Started</span>' : '<span class="tag warning">In Progress</span>';
  }

  function siteCard(site) {
    return `<article class="site-card" data-action="edit" data-id="${escapeHtml(site.id)}">
      <div class="card-top"><span class="tag ${escapeHtml(site.cluster)}">Cluster ${escapeHtml(site.cluster)}</span>${readinessTag(site)}</div>
      <h3>${escapeHtml(site.site)}</h3><div class="address">${escapeHtml(site.address || 'Address pending verification')}</div>
      <div class="tracks">
        ${trackCard(site, 'network', 'Network', site.networkStatus, site.networkDate, site.networkCRQ)}
        ${trackCard(site, 'server', 'Server', site.serverStatus, site.serverDate, site.serverCRQ)}
      </div>
      <div class="card-bottom"><span>${escapeHtml(site.serverRemarks || site.networkRemarks || 'Standard MOP verified')}</span><button class="button" data-action="edit" data-id="${escapeHtml(site.id)}">Details</button></div>
    </article>`;
  }

  function trackCard(site, track, label, status, date, crq) {
    return `<div class="track ${track}"><div class="track-head"><span>${label}</span>
      <button class="status ${status.replace(' ', '-')}" data-action="cycle" data-track="${track}" data-id="${escapeHtml(site.id)}" title="Click to cycle status">${escapeHtml(status)}</button></div>
      <div class="track-date">${escapeHtml(date || 'Date TBD')}</div><div class="crq">${escapeHtml(crq || 'CRQ pending')}</div></div>`;
  }

  function sorted(list) {
    return [...list].sort((a, b) => String(a[sortBy] || '').localeCompare(String(b[sortBy] || '')) * sortDirection);
  }

  function renderMatrix(list) {
    const sitesSorted = sorted(list);
    return `<section class="panel"><div class="section-heading"><div><h2>Site Readiness Directory (${list.length})</h2><p>Click a site for details or click a status to cycle it.</p></div>
      <div class="quick-row"><button class="button ${layoutMode === 'cards' ? 'primary' : ''}" data-action="layout" data-layout="cards">Cards</button><button class="button ${layoutMode === 'table' ? 'primary' : ''}" data-action="layout" data-layout="table">Table</button></div></div>
      ${layoutMode === 'cards' ? (sitesSorted.length ? `<div class="site-grid">${sitesSorted.map(siteCard).join('')}</div>` : '<div class="empty">No sites match these filters.</div>') : renderSiteTable(sitesSorted)}
    </section>`;
  }

  function renderSiteTable(list) {
    return `<div class="table-wrap"><table><thead><tr>
      ${[['cluster','Cluster'],['site','Site'],['networkStatus','Network'],['serverStatus','Server'],['overallStatus','Readiness']].map(([key,label]) => `<th data-action="sort" data-sort="${key}">${label}${sortBy === key ? (sortDirection > 0 ? ' ↑' : ' ↓') : ' ↕'}</th>`).join('')}
      <th>Action</th></tr></thead><tbody>${list.map((site) => `<tr data-action="edit" data-id="${escapeHtml(site.id)}">
      <td><span class="tag ${escapeHtml(site.cluster)}">${escapeHtml(site.cluster)}</span></td><td><strong>${escapeHtml(site.site)}</strong><br><span class="metric-sub">${escapeHtml(site.address)}</span></td>
      <td>${statusTag(site.networkStatus)}<br><button class="button" data-action="cycle" data-track="network" data-id="${escapeHtml(site.id)}">Update</button></td>
      <td>${statusTag(site.serverStatus)}<br><button class="button" data-action="cycle" data-track="server" data-id="${escapeHtml(site.id)}">Update</button></td>
      <td>${readinessTag(site)}</td><td><button class="button" data-action="edit" data-id="${escapeHtml(site.id)}">Edit</button></td></tr>`).join('')}</tbody></table></div>`;
  }

  function getEvents(list) {
    const events = [];
    list.forEach((site) => {
      if (site.networkDate) events.push({ site, track: 'Network', date: site.networkDate, status: site.networkStatus, crq: site.networkCRQ || 'CRQ Pending', remarks: site.networkRemarks });
      if (site.serverDate) events.push({ site, track: 'Server', date: site.serverDate, status: site.serverStatus, crq: site.serverCRQ && site.serverCRQ !== 'NA' ? site.serverCRQ : 'No Local Server / NA', remarks: site.serverRemarks });
    });
    return events.sort((a, b) => a.date.localeCompare(b.date));
  }

  function getAvailableScheduleSlots() {
    return sites.flatMap((site) => ['network', 'server']
      .filter((track) => !site[`${track}Date`] && site[`${track}Status`] !== 'Completed')
      .map((track) => ({ site, track })));
  }

  function renderSnapshotCalendar(list) {
    const year = Number(filters.year);
    const first = new Date(year, calendarMonth, 1).getDay();
    const days = new Date(year, calendarMonth + 1, 0).getDate();
    const calendarEvents = getEvents(list).filter((event) => dateIsInYear(event.date, filters.year));
    const monitoringEvents = scheduleEntries.filter((entry) => dateIsInYear(entry.scheduledDate, filters.year));
    const dateCells = Array.from({ length: first }, () => '<div class="snapshot-calendar-empty"></div>');

    for (let day = 1; day <= days; day += 1) {
      const date = `${filters.year}-${String(calendarMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const dayEvents = [
        ...calendarEvents.filter((event) => event.date === date).map((event) => ({
          label: `${event.track} · ${event.site.site.split(',')[0]}`,
          track: event.track
        })),
        ...monitoringEvents.filter((entry) => entry.scheduledDate === date).map((entry) => ({
          label: `${entry.category} · ${entry.title}`,
          track: 'Monitoring'
        }))
      ];
      const eventMarkup = dayEvents.slice(0, 1).map((event) =>
        `<div class="snapshot-calendar-event"><span>${escapeHtml(event.label)}</span><i class="${event.track === 'Server' ? 'server' : (event.track === 'Monitoring' ? 'monitoring' : 'network')}"></i></div>`
      ).join('');
      dateCells.push(`<button class="snapshot-calendar-day ${selectedDate === date ? 'selected' : ''}" data-action="date" data-date="${date}" title="${escapeHtml(dayEvents.map((event) => event.label).join(' · '))}">
        <span>${day}</span>${eventMarkup}
      </button>`);
    }

    const monthTitle = new Date(year, calendarMonth, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const totalEvents = calendarEvents.length + monitoringEvents.length;
    return `<section class="panel snapshot-calendar-panel">
      <div class="snapshot-calendar-heading">
        <div><h2>Live Failover Execution Calendar</h2><p>${totalEvents} site schedules · ${monitoringEvents.length} CRQ/monitoring items</p></div>
        <div class="snapshot-calendar-nav">
          <button data-action="month" data-delta="-1" ${calendarMonth <= 0 ? 'disabled' : ''} aria-label="Previous month">‹</button>
          <strong>${monthTitle}</strong>
          <button data-action="month" data-delta="1" ${calendarMonth >= 11 ? 'disabled' : ''} aria-label="Next month">›</button>
        </div>
      </div>
      <div class="snapshot-calendar-grid">
        ${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((day) => `<div class="snapshot-calendar-weekday">${day}</div>`).join('')}
        ${dateCells.join('')}
      </div>
    </section>`;
  }

  function renderCalendar(list) {
    const year = Number(filters.year);
    const first = new Date(year, calendarMonth, 1).getDay();
    const days = new Date(year, calendarMonth + 1, 0).getDate();
    const dateCells = Array.from({ length: first }, () => '<div></div>');
    const calendarEvents = getEvents(list).filter((event) => dateIsInYear(event.date, filters.year));
    const monitoringEvents = scheduleEntries.filter((entry) => dateIsInYear(entry.scheduledDate, filters.year));
    const allEvents = getEvents(sites);
    for (let day = 1; day <= days; day += 1) {
      const date = `${filters.year}-${String(calendarMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const daySiteEvents = calendarEvents.filter((event) => event.date === date);
      const dayMonitoringEvents = monitoringEvents.filter((entry) => entry.scheduledDate === date);
      const dayEvents = [
        ...daySiteEvents.map((event) => ({ label: `${event.track} · ${event.site.site.split(',')[0]}`, track: event.track })),
        ...dayMonitoringEvents.map((entry) => ({ label: `${entry.category} · ${entry.title}`, monitoring: true }))
      ];
      dateCells.push(`<button class="day ${selectedDate === date ? 'selected' : ''}" data-action="date" data-date="${date}"><span class="day-num">${day}</span>${dayEvents.slice(0, 2).map((event) => `<div class="event-label">${escapeHtml(event.label)}</div><div class="event-dot ${event.monitoring ? 'monitoring' : (event.track === 'Server' ? 'server' : '')}"></div>`).join('')}${dayEvents.length > 2 ? `<div class="event-label">+${dayEvents.length - 2} more</div>` : ''}</button>`);
    }
    const events = calendarEvents.filter((event) => event.date === selectedDate);
    const selectedMonitoringEvents = monitoringEvents.filter((entry) => entry.scheduledDate === selectedDate);
    const dateHasEvents = allEvents.some((event) => event.date === selectedDate);
    const availableSlots = getAvailableScheduleSlots();
    const scheduleDateIsValid = dateIsInYear(selectedDate, filters.year);
    const canSchedule = scheduleDateIsValid && availableSlots.length > 0;
    const scheduleHint = !availableSlots.length
      ? 'No unscheduled site tracks are available.'
      : (dateHasEvents || selectedMonitoringEvents.length ? 'You can add another schedule to this date.' : 'You can add a schedule to this date.');
    const monthTitle = new Date(year, calendarMonth, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const siteEventCards = events.map((event) => `<div class="event-card" data-action="edit" data-id="${escapeHtml(event.site.id)}">
      <span class="tag ${event.track === 'Network' ? '' : 'Bel'}">${event.track} BCP</span><h4>${escapeHtml(event.site.site)}</h4><p>${escapeHtml(event.crq)} · ${escapeHtml(event.status)}</p><p>${escapeHtml(event.remarks || 'Standard MOP switching executed')}</p>
      <button class="button" data-action="calendar-toggle" data-id="${escapeHtml(event.site.id)}" data-track="${event.track.toLowerCase()}">${event.status === 'Completed' ? 'Mark In Progress' : 'Mark Completed'}</button></div>`).join('');
    const monitoringCards = selectedMonitoringEvents.map((entry) => `<div class="event-card monitoring-card">
      <div class="card-top"><span class="tag neutral">${escapeHtml(entry.category)}</span><span class="tag ${entry.status === 'Completed' ? 'success' : 'warning'}">${escapeHtml(entry.status)}</span></div>
      <h4>${escapeHtml(entry.title)}</h4><p>${escapeHtml(entry.location || 'No site or location specified')}${entry.crq ? ` · CRQ ${escapeHtml(entry.crq)}` : ''}</p>
      <p>${escapeHtml(entry.notes || 'No additional notes.')}</p>
      <div class="quick-row"><button class="button" data-action="edit-monitoring" data-id="${escapeHtml(entry.id)}">Edit</button><button class="button" data-action="delete-monitoring" data-id="${escapeHtml(entry.id)}">Delete</button></div></div>`).join('');
    const eventCards = siteEventCards + monitoringCards || '<div class="empty">No schedules or monitoring items on this date.</div>';
    return `<div class="calendar-layout"><section class="panel">
      <div class="section-heading"><div><h2>Live Failover Execution Calendar</h2><p>${calendarEvents.length} site schedules · ${monitoringEvents.length} CRQ/monitoring items</p></div>
      <div class="quick-row"><button class="button" data-action="month" data-delta="-1" ${calendarMonth <= 0 ? 'disabled' : ''}>‹</button><strong>${monthTitle}</strong><button class="button" data-action="month" data-delta="1" ${calendarMonth >= 11 ? 'disabled' : ''}>›</button></div></div>
      <div class="calendar-grid">${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((day) => `<div class="weekday">${day}</div>`).join('')}${dateCells.join('')}</div>
    </section><section class="panel"><div class="section-heading"><div><h2>Schedules on ${escapeHtml(selectedDate)}</h2><p>${events.length + selectedMonitoringEvents.length} scheduled or monitored</p></div></div>
      <div class="schedule-actions"><button class="button" data-action="schedule-open" ${canSchedule ? '' : 'disabled'}>Add site schedule</button><button class="button primary" data-action="calendar-site-open">Add site / BCP record</button></div>
      <p class="schedule-hint">${escapeHtml(scheduleHint)}</p>${eventCards}</section></div>`;
  }

  function boardGroup(list) {
    return [
      ['Fully Ready', list.filter((site) => overallStatus(site) === 'Fully Completed')],
      ['In Progress', list.filter((site) => site.networkStatus === 'In Progress' || site.serverStatus === 'In Progress')],
      ['Network Done · Server Pending', list.filter((site) => site.networkStatus === 'Completed' && site.serverStatus === 'Not Started')],
      ['Not Ready', list.filter((site) => overallStatus(site) === 'Not Ready')],
      ['Not Started', list.filter((site) => overallStatus(site) === 'Not Started')],
      ['Other Partial', list.filter((site) => overallStatus(site) === 'Partially Completed' && site.networkStatus !== 'In Progress' && site.serverStatus !== 'In Progress' && !(site.networkStatus === 'Completed' && site.serverStatus === 'Not Started'))]
    ];
  }

  function renderKanban(list) {
    return `<div class="board">${boardGroup(list).map(([title, items]) => `<section class="board-column"><div class="board-title"><span>${title}</span><span>${items.length}</span></div><div class="board-items">${items.length ? items.map((site) => `<article class="site-card" data-action="edit" data-id="${escapeHtml(site.id)}"><div class="card-top"><span class="tag ${escapeHtml(site.cluster)}">${escapeHtml(site.cluster)}</span><button class="button" data-action="advance" data-id="${escapeHtml(site.id)}">Update ›</button></div><h3>${escapeHtml(site.site)}</h3><div class="metric-sub">Network: ${escapeHtml(site.networkStatus)}<br>Server: ${escapeHtml(site.serverStatus)}</div></article>`).join('') : '<div class="empty">No sites in this stage.</div>'}</div></section>`).join('')}</div>`;
  }

  function renderTimeline(list) {
    return `<section class="panel"><div class="section-heading"><div><h2>BCP Execution Timeline</h2><p>Failover milestones across Network and Server tracks · January–December ${filters.year}</p></div></div>
      <div class="timeline-wrap"><div class="timeline"><div class="timeline-months"><div>Site / Cluster</div>${months.map((month) => `<div>${month.slice(0,3)}</div>`).join('')}</div>
      ${clusters.map((cluster) => `<div class="metric-label" style="padding:12px 0 5px">Cluster ${cluster}</div>${list.filter((site) => site.cluster === cluster).map((site) => {
        const net = dateIsInYear(site.networkDate, filters.year) ? (site.networkMonthNum || monthNumbers[site.networkMonth] || Number(site.networkDate.slice(5, 7))) - 1 : -1;
        const srv = dateIsInYear(site.serverDate, filters.year) ? (site.serverMonthNum || monthNumbers[site.serverMonth] || Number(site.serverDate.slice(5, 7))) - 1 : -1;
        return `<div class="timeline-row" data-action="edit" data-id="${escapeHtml(site.id)}"><div class="timeline-site">${escapeHtml(site.site)}</div>${months.map((_, index) => `<div class="timeline-cell">${index === net && net >= 0 ? '<span class="mark" title="Network"></span>' : ''}${index === srv && srv >= 0 ? '<span class="mark server" title="Server"></span>' : ''}</div>`).join('')}</div>`;
      }).join('')}`).join('')}</div></div></section>`;
  }

  function renderGuide() {
    const procedures = window.bcpMethodOfProcedures || {};
    const network = procedures.network || {};
    const router = network.router || {};
    const firewall = network.firewall || {};
    const coreSwitch = network.coreSwitch || {};
    const networkTests = network.testingChecklist || {};
    const server = procedures.server || {};
    const architecture = server.architecture || {};
    const commands = Array.isArray(server.testingChecklist) ? server.testingChecklist : [];
    const checklist = (items) => `<ul class="guide-checklist">${(items || []).map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`;
    return `<section class="panel" style="margin-bottom:14px"><h2>Scope &amp; Test</h2><p class="metric-sub">BCP failover scope, impact assessments, and verification checks</p></section>
      <div class="guide-grid scope-test-grid">
        <section class="panel">
          <div class="mop-band network-band">Scope</div>
          <section class="mop-section">
            <h3>Network scope</h3>
            <h4>${escapeHtml(router.title || 'Network Router FO method of procedure')}</h4>
            <p class="guide-flow">${escapeHtml(router.pattern || '')}</p>
            <h4>Example</h4>
            <ol class="schedule-list">${(router.scheduleExample || []).map((step) => `<li><span>${escapeHtml(step.day)}</span><strong>${escapeHtml(step.action)}</strong></li>`).join('')}</ol>
            <div class="guide-note"><strong>Objective:</strong> ${escapeHtml(router.objective || '')}<br><strong>Impact Assessment:</strong> ${escapeHtml(router.impactAssessment || '')}</div>
          </section>
          <div class="guide-subgrid">
            <section class="guide-step"><h3>${escapeHtml(firewall.title || 'Firewall FO method of procedure')}</h3><p>${escapeHtml(firewall.scope || '')}</p><p><strong>Impact Assessment:</strong> ${escapeHtml(firewall.impactAssessment || '')}</p></section>
            <section class="guide-step"><h3>${escapeHtml(coreSwitch.title || 'Core Switch FO method of procedure')}</h3><p>${escapeHtml(coreSwitch.pattern || '')}</p><p><strong>Impact Assessment:</strong> ${escapeHtml(coreSwitch.impactAssessment || '')}</p></section>
          </div>
          <section class="mop-section">
            <h3>Server scope</h3>
            <h4>Server switching method of procedure</h4>
            <p class="guide-flow">${escapeHtml(architecture.pattern || '')}</p>
            <h4>Example</h4>
            <div class="guide-step">${escapeHtml(architecture.adDns || '')}</div>
            <div class="guide-step">${escapeHtml(architecture.dhcp || '')}</div>
            <div class="guide-note">${escapeHtml(architecture.note || '')}</div>
          </section>
        </section>
        <section class="panel">
          <div class="mop-band server-band">Test</div>
          <section class="mop-section">
            <h3>Network tests</h3>
            <h4>Pre Test before Failover</h4>${checklist(networkTests.preTest)}
            <h4>Post Test after Failover</h4>${checklist(networkTests.postTest)}
          </section>
          <section class="mop-section">
            <h3>Server tests</h3>
            ${commands.map((item) => `<div class="command"><div><strong>${escapeHtml(item.tool)}</strong><br><span class="metric-sub">${escapeHtml(item.expected)}</span><br><code>${escapeHtml(item.command)}</code></div><button class="button" data-action="copy" data-copy="${escapeHtml(item.command)}">Copy</button></div>`).join('')}
          </section>
        </section>
      </div>`;
  }

  function renderModal() {
    if (addingCalendarSite) return renderCalendarSiteModal();
    if (editingScheduleEntry) return renderMonitoringModal();
    if (!editingSite) return schedulingDate ? renderScheduleModal() : '';
    const site = editingSite;
    const input = (label, key, type, full) => `<div class="field ${full ? 'full' : ''}"><label for="field-${key}">${label}</label><input id="field-${key}" name="${key}" type="${type || 'text'}" value="${escapeHtml(site[key] || '')}"></div>`;
    const select = (label, key) => `<div class="field"><label for="field-${key}">${label}</label><select id="field-${key}" name="${key}">${['Completed','In Progress','Not Started','Not Ready'].map((status) => `<option ${site[key] === status ? 'selected' : ''}>${status}</option>`).join('')}</select></div>`;
    return `<div class="modal-backdrop" data-action="close-backdrop"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
      <div class="modal-head"><h2 id="modalTitle">${escapeHtml(site.site)} · Cluster ${escapeHtml(site.cluster)}</h2><button class="button" data-action="close">Close</button></div>
      <form id="siteForm"><div class="form-grid">
        ${input('Site name','site','text',true)}${input('Address','address','text',true)}
        <div class="field full"><strong>Network BCP</strong></div>${select('Status','networkStatus')}${input('Failover date','networkDate','date')}${input('Approved CRQ','networkCRQ')}${input('Remarks','networkRemarks','text',true)}
        <div class="field full"><strong>Server BCP</strong></div>${select('Status','serverStatus')}${input('Failover date','serverDate','date')}${input('Approved CRQ','serverCRQ')}${input('Remarks','serverRemarks','text',true)}
      </div><div class="modal-foot"><button type="button" class="button" data-action="close">Cancel</button><button type="submit" class="button primary">Save Changes</button></div></form>
    </section></div>`;
  }

  function renderCalendarSiteModal() {
    const clusterOptions = clusters.map((cluster) =>
      `<option value="${cluster}">${cluster}</option>`
    ).join('');
    const statusOptions = calendarSiteStatuses.map((status) =>
      `<option value="${status}">${status}</option>`
    ).join('');
    return `<div class="modal-backdrop" data-action="close-backdrop"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
      <div class="modal-head"><h2 id="modalTitle">Add a site / BCP record</h2><button class="button" data-action="close">Close</button></div>
      <form id="calendarSiteForm"><div class="form-grid">
        <p class="field full">This adds a site to the selected year and updates the dashboard and readiness totals. Planned is counted as Not Started.</p>
        <div class="field full"><label for="calendar-site-name">Site name or activity</label><input id="calendar-site-name" name="site" type="text" maxlength="255" required></div>
        <div class="field"><label for="calendar-site-cluster">Cluster</label><select id="calendar-site-cluster" name="cluster" required>${clusterOptions}</select></div>
        <div class="field"><label for="calendar-site-track">BCP track</label><select id="calendar-site-track" name="track" required><option value="network">Network BCP</option><option value="server">Server BCP</option></select></div>
        <div class="field"><label for="calendar-site-status">Status</label><select id="calendar-site-status" name="status" required>${statusOptions}</select></div>
        <div class="field"><label for="calendar-site-date">Date</label><input id="calendar-site-date" name="date" type="date" min="${filters.year}-01-01" max="${filters.year}-12-31" value="${escapeHtml(selectedDate)}" required></div>
        <div class="field full"><label for="calendar-site-address">Address or location (optional)</label><input id="calendar-site-address" name="address" type="text" maxlength="500"></div>
        <div class="field full"><label for="calendar-site-crq">CRQ (optional)</label><input id="calendar-site-crq" name="crq" type="text" maxlength="255"></div>
        <div class="field full"><label for="calendar-site-notes">Notes (optional)</label><textarea id="calendar-site-notes" name="notes" rows="3" maxlength="5000"></textarea></div>
      </div><div class="modal-foot"><button type="button" class="button" data-action="close">Cancel</button><button type="submit" class="button primary">Add to system</button></div></form>
    </section></div>`;
  }

  function renderMonitoringModal() {
    const entry = editingScheduleEntry;
    const categories = monitoringCategories.map((category) =>
      `<option value="${category}" ${entry.category === category ? 'selected' : ''}>${category}</option>`
    ).join('');
    const statuses = monitoringStatuses.map((status) =>
      `<option value="${status}" ${entry.status === status ? 'selected' : ''}>${status}</option>`
    ).join('');
    return `<div class="modal-backdrop" data-action="close-backdrop"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
      <div class="modal-head"><h2 id="modalTitle">${entry.id ? 'Edit' : 'Add'} CRQ / Monitoring Item</h2><button class="button" data-action="close">Close</button></div>
      <form id="monitoringForm"><div class="form-grid">
        <div class="field full"><label for="monitoring-title">Activity or monitoring title</label><input id="monitoring-title" name="title" type="text" maxlength="255" value="${escapeHtml(entry.title)}" required></div>
        <div class="field"><label for="monitoring-category">Category</label><select id="monitoring-category" name="category">${categories}</select></div>
        <div class="field"><label for="monitoring-status">Status</label><select id="monitoring-status" name="status">${statuses}</select></div>
        <div class="field"><label for="monitoring-date">Date</label><input id="monitoring-date" name="scheduledDate" type="date" min="${filters.year}-01-01" max="${filters.year}-12-31" value="${escapeHtml(entry.scheduledDate)}" required></div>
        <div class="field"><label for="monitoring-location">Site or location (optional)</label><input id="monitoring-location" name="location" type="text" maxlength="255" value="${escapeHtml(entry.location)}"></div>
        <div class="field full"><label for="monitoring-crq">CRQ (optional)</label><input id="monitoring-crq" name="crq" type="text" maxlength="255" value="${escapeHtml(entry.crq)}"></div>
        <div class="field full"><label for="monitoring-notes">Notes (optional)</label><textarea id="monitoring-notes" name="notes" rows="3" maxlength="5000">${escapeHtml(entry.notes)}</textarea></div>
      </div><div class="modal-foot"><button type="button" class="button" data-action="close">Cancel</button><button type="submit" class="button primary">Save Item</button></div></form>
    </section></div>`;
  }

  function renderScheduleModal() {
    const availableSlots = getAvailableScheduleSlots();
    const options = availableSlots.map(({ site, track }) => `<option value="${escapeHtml(site.id)}|${track}">${escapeHtml(site.site)} · ${escapeHtml(site.cluster)} · ${track === 'network' ? 'Network' : 'Server'} BCP</option>`).join('');
    return `<div class="modal-backdrop" data-action="close-backdrop"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
      <div class="modal-head"><h2 id="modalTitle">Add a failover schedule</h2><button class="button" data-action="close">Close</button></div>
      <form id="scheduleForm"><div class="form-grid">
        <div class="field full"><label for="schedule-slot">Available site and track</label><select id="schedule-slot" name="slot" required><option value="">Choose a site and track</option>${options}</select></div>
        <div class="field full"><label for="schedule-date">Schedule date</label><input id="schedule-date" name="date" type="date" value="${escapeHtml(schedulingDate)}" min="${filters.year}-01-01" max="${filters.year}-12-31" required></div>
        <div class="field full"><label for="schedule-crq">Approved CRQ (optional)</label><input id="schedule-crq" name="crq" type="text" maxlength="255"></div>
        <div class="field full"><label for="schedule-remarks">Notes (optional)</label><input id="schedule-remarks" name="remarks" type="text" maxlength="5000"></div>
        ${availableSlots.length ? '' : '<p class="field full">All site tracks already have a schedule or are completed.</p>'}
      </div><div class="modal-foot"><button type="button" class="button" data-action="close">Cancel</button><button type="submit" class="button primary" ${availableSlots.length ? '' : 'disabled'}>Save schedule</button></div></form>
    </section></div>`;
  }

  function render() {
    document.body.classList.toggle('dark', dark);
    const list = getFilteredSites();
    const metrics = calculateMetrics(list);
    let view;
    if (currentView === 'analytics') view = renderOverview(list, metrics);
    else if (currentView === 'matrix') view = renderMatrix(list);
    else if (currentView === 'calendar') view = renderCalendar(list);
    else if (currentView === 'kanban') view = renderKanban(list);
    else if (currentView === 'timeline') view = renderTimeline(list);
    else view = renderGuide();
    app.innerHTML = `<div class="shell">${renderHeader()}<main class="main">${renderMetrics(list, metrics)}${renderFilters(list)}${view}</main>
      <footer class="footer"><div class="footer-inner"><span><strong>IT BCP READINESS DASHBOARD</strong> · <span>${storageMode === 'database' ? 'XAMPP MySQL storage' : 'Browser storage'}</span></span><span>Clusters: Noel · Bel · VisMin · AJ</span></div></footer>${renderModal()}</div>`;
    const track = document.getElementById('trackFilter');
    const status = document.getElementById('statusFilter');
    if (track) track.value = filters.track;
    if (status) status.value = filters.status;
    const month = document.getElementById('monthFilter');
    if (month) month.value = filters.asOfMonth;
    const year = document.getElementById('yearFilter');
    if (year) year.value = filters.year;
    renderToast();
  }

  async function updateSiteStatus(id, track, status) {
    const updated = sites.map((site) => {
      if (site.id !== id) return site;
      const next = { ...site, [track === 'network' ? 'networkStatus' : 'serverStatus']: status };
      next.overallStatus = overallStatus(next);
      return next;
    });
    if (await saveSites(updated)) showToast(`${track === 'network' ? 'Network' : 'Server'} status updated to ${status}`);
  }

  function parseCsv(text) {
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < text.length; i += 1) {
      const char = text[i];
      if (quoted && char === '"' && text[i + 1] === '"') { cell += '"'; i += 1; }
      else if (char === '"') quoted = !quoted;
      else if (char === ',' && !quoted) { row.push(cell); cell = ''; }
      else if ((char === '\n' || char === '\r') && !quoted) {
        if (char === '\r' && text[i + 1] === '\n') i += 1;
        row.push(cell); cell = '';
        if (row.some((value) => value.trim() !== '')) rows.push(row);
        row = [];
      } else cell += char;
    }
    row.push(cell);
    if (row.some((value) => value.trim() !== '')) rows.push(row);
    if (rows.length < 2) {
      throw new Error('This CSV has no site data rows. Add at least one filled site beneath the header, save the completed sheet as CSV, then import that saved file (not the blank template).');
    }
    const headers = rows[0].map((header) => header.trim().replace(/^\uFEFF/, ''));
    return rows.slice(1).map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index] || ''])));
  }

  function normalizeImportDate(value, statedYear) {
    const date = String(value || '').trim();
    if (!date) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;

    const textDate = date.match(/^(\d{1,2})[-\s]([A-Za-z]{3,9})[-\s](\d{2}|\d{4})$/);
    if (textDate) {
      const month = months.findIndex((name) => name.slice(0, 3).toLowerCase() === textDate[2].slice(0, 3).toLowerCase()) + 1;
      const shortYear = Number(textDate[3]);
      const year = textDate[3].length === 4
        ? shortYear
        : (/^\d{4}$/.test(statedYear) && Number(statedYear) % 100 === shortYear
          ? Number(statedYear)
          : (shortYear <= 49 ? 2000 + shortYear : 1900 + shortYear));
      if (month) return `${year}-${String(month).padStart(2, '0')}-${String(Number(textDate[1])).padStart(2, '0')}`;
    }

    if (/^\d+(?:\.\d+)?$/.test(date)) {
      const serial = Number(date);
      if (serial >= 1 && serial < 2958466) {
        const excelDate = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000);
        return `${excelDate.getUTCFullYear()}-${String(excelDate.getUTCMonth() + 1).padStart(2, '0')}-${String(excelDate.getUTCDate()).padStart(2, '0')}`;
      }
    }
    return date;
  }

  function importCsv(file) {
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const rows = parseCsv(String(reader.result || ''));
        const validStatuses = new Set(['Completed', 'In Progress', 'Not Started', 'Not Ready']);
        const existingSites = new Set(sites.map((site) => `${site.cluster.toLowerCase()}|${site.site.trim().toLowerCase()}`));
        const importedSites = new Set();
        const importedYears = new Set();
        const imported = rows.map((row, index) => {
          const value = (...keys) => {
            for (const key of keys) if (row[key] !== undefined && row[key] !== '') return String(row[key]);
            return '';
          };
          const rowNumber = index + 2;
          const cluster = value('Cluster', 'cluster').trim();
          const siteName = value('Site', 'site', 'Site Name').trim();
          const networkValue = value('Network_Status', 'NetworkStatus', 'Network');
          const serverValue = value('Server_Status', 'ServerStatus', 'Server');
          const statedYear = value('Year').trim();
          const networkDate = normalizeImportDate(value('Network_Date', 'NetworkDate'), statedYear);
          const serverDate = normalizeImportDate(value('Server_Date', 'ServerDate'), statedYear);
          const normalizeStatus = (status) => /^(?:n\/?a|n\.a\.)$/i.test(status.trim()) ? '' : status.trim();
          const networkStatus = normalizeStatus(networkValue) || 'Not Started';
          const serverStatus = normalizeStatus(serverValue) || 'Not Started';
          if (!clusters.includes(cluster)) {
            throw new Error(`Row ${rowNumber}: Cluster must be Noel, Bel, VisMin, or AJ.`);
          }
          if (!siteName || siteName.length > 255) {
            throw new Error(`Row ${rowNumber}: Enter a site name of 1–255 characters.`);
          }
          if (!validStatuses.has(networkStatus) || !validStatuses.has(serverStatus)) {
            throw new Error(`Row ${rowNumber}: Status must be Completed, In Progress, Not Started, or Not Ready.`);
          }
          if (!networkDate && !serverDate) {
            throw new Error(`Row ${rowNumber}: Enter a Network_Date or Server_Date so the site appears in its year.`);
          }
          if (statedYear && !/^\d{4}$/.test(statedYear)) {
            throw new Error(`Row ${rowNumber}: Year must be a four-digit year, such as 2027.`);
          }
          if (statedYear && ((networkDate && networkDate.slice(0, 4) !== statedYear)
            || (serverDate && serverDate.slice(0, 4) !== statedYear))) {
            throw new Error(`Row ${rowNumber}: Network_Date and Server_Date must use the Year entered in this row (${statedYear}).`);
          }
          if ((networkDate && !isValidDateInYear(networkDate, networkDate.slice(0, 4)))
            || (serverDate && !isValidDateInYear(serverDate, serverDate.slice(0, 4)))) {
            throw new Error(`Row ${rowNumber}: Dates must be valid and use YYYY-MM-DD or Excel format such as 02-Jan-27.`);
          }
          if (networkDate) importedYears.add(networkDate.slice(0, 4));
          if (serverDate) importedYears.add(serverDate.slice(0, 4));
          const duplicateKey = `${cluster.toLowerCase()}|${siteName.toLowerCase()}`;
          if (existingSites.has(duplicateKey) || importedSites.has(duplicateKey)) {
            throw new Error(`Row ${rowNumber}: ${siteName} already exists in cluster ${cluster}; bulk import only adds new sites.`);
          }
          importedSites.add(duplicateKey);
          const site = {
            id: `site-imported-${Date.now()}-${index + 1}`,
            cluster,
            site: siteName,
            address: value('Address', 'address'),
            networkStatus,
            networkDate,
            networkCRQ: value('Network_CRQ', 'NetworkCRQ', 'CRQ'),
            networkRemarks: value('Network_Remarks', 'Remarks'),
            serverStatus,
            serverDate,
            serverCRQ: value('Server_CRQ', 'ServerCRQ'),
            serverRemarks: value('Server_Remarks')
          };
          site.networkMonthNum = site.networkDate ? Number(site.networkDate.slice(5, 7)) : undefined;
          site.networkMonth = site.networkMonthNum ? months[site.networkMonthNum - 1] : '';
          site.serverMonthNum = site.serverDate ? Number(site.serverDate.slice(5, 7)) : undefined;
          site.serverMonth = site.serverMonthNum ? months[site.serverMonthNum - 1] : '';
          site.overallStatus = overallStatus(site);
          return site;
        });
        if (await saveSites([...sites, ...imported])) {
          const years = Array.from(importedYears).sort();
          if (years.length === 1) {
            filters.year = years[0];
            const [, selectedMonth, selectedDay] = selectedDate.split('-').map(Number);
            const month = selectedMonth || 1;
            const lastDay = new Date(Number(years[0]), month, 0).getDate();
            selectedDate = `${years[0]}-${String(month).padStart(2, '0')}-${String(Math.min(selectedDay || 1, lastDay)).padStart(2, '0')}`;
            calendarMonth = month - 1;
          }
          const yearMessage = years.length === 1
            ? ` for ${years[0]}; the year filter is now set to ${years[0]}`
            : ` for years ${years.join(', ')}; select a year filter to view the records`;
          const storageMessage = storageMode === 'database' ? '' : ' (saved in this browser only, not XAMPP)';
          showToast(`Imported ${imported.length} new sites${yearMessage}${storageMessage}.`);
        }
      } catch (error) {
        console.error('CSV import failed:', error);
        showToast(error.message || 'Could not read the CSV file.');
      }
    };
    reader.onerror = () => showToast('Could not read the selected file.');
    reader.readAsText(file);
  }

  function downloadCsvTemplate() {
    const csv = siteCsvTemplateHeaders.map((header) => `"${header}"`).join(',');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'BCP_Site_Bulk_Import_Template.csv';
    link.click();
    URL.revokeObjectURL(url);
    showToast('Bulk site import template downloaded. Add one site per row, then import the completed CSV.');
  }

  function exportCsv() {
    const rows = getFilteredSites().map((site) => [
      site.cluster, site.site, site.address, site.networkStatus, site.networkMonth || '', site.networkDate || '',
      site.networkCRQ || '', site.networkRemarks || '', site.serverStatus, site.serverMonth || '',
      site.serverDate || '', site.serverCRQ || '', site.serverRemarks || '', overallStatus(site)
    ]);
    const csv = [siteCsvHeaders, ...rows].map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `IT_BCP_Site_Readiness_${new Date().toISOString().slice(0,10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    showToast('Filtered site list exported to CSV.');
  }

  function openSite(id) {
    const site = sites.find((item) => item.id === id);
    if (site) {
      schedulingDate = null;
      addingCalendarSite = false;
      editingScheduleEntry = null;
      editingSite = { ...site };
      render();
      document.getElementById('field-site').focus();
    }
  }

  app.addEventListener('click', async (event) => {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    const action = target.dataset.action;
    if (action === 'view') { currentView = target.dataset.view; render(); }
    else if (action === 'logout') {
      try {
        await requestDatabase('api/auth.php', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({ action: 'logout' })
        });
        window.location.replace('login.php');
      } catch (error) {
        console.error('Unable to sign out:', error);
        showToast(error.message || 'Could not sign out.');
      }
    }
    else if (action === 'theme') {
      dark = !dark;
      try { localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light'); } catch (error) { console.error('Unable to save theme:', error); }
      render();
    } else if (action === 'import') document.getElementById('csvInput').click();
    else if (action === 'template') downloadCsvTemplate();
    else if (action === 'export') exportCsv();
    else if (action === 'reset') {
      if (window.confirm('Reset all sites to the original 48-site template?')) {
        if (await saveSites(window.initialSitesData.map((site) => ({ ...site })))) {
          showToast('Site data restored to the original template.');
        }
      }
    } else if (action === 'cluster') { filters.cluster = target.dataset.value; render(); }
    else if (action === 'clear') {
      filters = { search: '', cluster: 'All', track: 'Both', status: 'All', asOfMonth: 'All', year: defaultYear };
      render();
    } else if (action === 'quick-all') { filters.status = 'All'; filters.track = 'Both'; render(); }
    else if (action === 'quick-active') { filters.status = 'In Progress'; filters.track = 'Both'; render(); }
    else if (action === 'quick-completed') { filters.status = 'Completed'; filters.track = 'Both'; render(); }
    else if (action === 'metric-all') { filters.track = 'Both'; filters.status = 'All'; currentView = 'matrix'; render(); }
    else if (action === 'metric-network') { filters.track = 'Network'; currentView = 'matrix'; render(); }
    else if (action === 'metric-server') { filters.track = 'Server'; currentView = 'matrix'; render(); }
    else if (action === 'metric-completed') { filters.status = 'Completed'; currentView = 'matrix'; render(); }
    else if (action === 'layout') { layoutMode = target.dataset.layout; render(); }
    else if (action === 'sort') { sortDirection = sortBy === target.dataset.sort ? -sortDirection : 1; sortBy = target.dataset.sort; render(); }
    else if (action === 'edit' && target.dataset.id) { event.stopPropagation(); openSite(target.dataset.id); }
    else if (action === 'cycle') {
      event.stopPropagation();
      const site = sites.find((item) => item.id === target.dataset.id);
      if (!site) return;
      const key = target.dataset.track === 'network' ? 'networkStatus' : 'serverStatus';
      const sequence = ['Completed', 'In Progress', 'Not Started', 'Not Ready'];
      await updateSiteStatus(site.id, target.dataset.track, sequence[(sequence.indexOf(site[key]) + 1) % sequence.length]);
    } else if (action === 'date') { selectedDate = target.dataset.date; render(); }
    else if (action === 'month') { calendarMonth = Math.min(11, Math.max(0, calendarMonth + Number(target.dataset.delta))); render(); }
    else if (action === 'schedule-open') { addingCalendarSite = false; editingScheduleEntry = null; schedulingDate = selectedDate; render(); }
    else if (action === 'calendar-site-open') {
      editingSite = null;
      addingCalendarSite = true;
      schedulingDate = null;
      editingScheduleEntry = null;
      render();
    } else if (action === 'edit-monitoring') {
      const entry = scheduleEntries.find((item) => item.id === target.dataset.id);
      if (entry) {
        editingSite = null;
        addingCalendarSite = false;
        schedulingDate = null;
        editingScheduleEntry = { ...entry };
        render();
      }
    } else if (action === 'delete-monitoring') {
      event.stopPropagation();
      if (window.confirm('Delete this CRQ / monitoring item?') && await deleteScheduleEntry(target.dataset.id)) {
        showToast('Monitoring item deleted.');
      }
    }
    else if (action === 'calendar-toggle') {
      const site = sites.find((item) => item.id === target.dataset.id);
      if (site) await updateSiteStatus(site.id, target.dataset.track, site[`${target.dataset.track}Status`] === 'Completed' ? 'In Progress' : 'Completed');
    } else if (action === 'advance') {
      const site = sites.find((item) => item.id === target.dataset.id);
      if (site) {
        if (site.serverStatus !== 'Completed') await updateSiteStatus(site.id, 'server', 'Completed');
        else openSite(site.id);
      }
    } else if (action === 'close') editingSite = null, editingScheduleEntry = null, addingCalendarSite = false, schedulingDate = null, render();
    else if (action === 'close-backdrop' && event.target === target) editingSite = null, editingScheduleEntry = null, addingCalendarSite = false, schedulingDate = null, render();
    else if (action === 'copy') {
      const text = target.dataset.copy;
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(() => showToast('Command copied.')).catch((error) => { console.error('Clipboard copy failed:', error); showToast('Could not copy. Select and copy the command manually.'); });
      else showToast('Clipboard access is unavailable in this browser.');
    }
  });

  app.addEventListener('input', (event) => {
    if (event.target.id !== 'searchBox') return;
    const value = event.target.value;
    const cursor = event.target.selectionStart;
    filters.search = value;
    render();
    const search = document.getElementById('searchBox');
    if (search) { search.focus(); search.setSelectionRange(cursor, cursor); }
  });

  app.addEventListener('change', (event) => {
    if (event.target.id === 'trackFilter') filters.track = event.target.value;
    else if (event.target.id === 'statusFilter') filters.status = event.target.value;
    else if (event.target.id === 'monthFilter') filters.asOfMonth = event.target.value;
    else if (event.target.id === 'yearFilter') {
      filters.year = event.target.value;
      const day = Number(selectedDate.slice(8, 10));
      const lastDay = new Date(Number(filters.year), calendarMonth + 1, 0).getDate();
      selectedDate = `${filters.year}-${String(calendarMonth + 1).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
    }
    else if (event.target.id === 'csvInput') {
      const file = event.target.files && event.target.files[0];
      if (file) importCsv(file);
      event.target.value = '';
      return;
    } else if (editingSite && event.target.name) {
      editingSite[event.target.name] = event.target.value;
      return;
    } else return;
    render();
  });

  app.addEventListener('submit', async (event) => {
    if (event.target.id === 'calendarSiteForm' && addingCalendarSite) {
      event.preventDefault();
      const formData = new FormData(event.target);
      const siteName = String(formData.get('site') || '').trim();
      const cluster = String(formData.get('cluster') || '');
      const track = String(formData.get('track') || '');
      const status = String(formData.get('status') || '');
      const date = String(formData.get('date') || '');
      if (!siteName || siteName.length > 255 || !clusters.includes(cluster) || !['network', 'server'].includes(track)) {
        showToast('Enter a site name and choose a valid cluster and BCP track.');
        return;
      }
      if (!calendarSiteStatuses.includes(status)) {
        showToast('Choose a valid site status.');
        return;
      }
      if (!isValidDateInYear(date, filters.year)) {
        showToast(`Choose a valid date in ${filters.year}.`);
        return;
      }

      const bcpStatus = status === 'Planned' ? 'Not Started' : status;
      const monthNumber = Number(date.slice(5, 7));
      const newSite = {
        id: `site-calendar-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        cluster,
        site: siteName,
        address: String(formData.get('address') || '').trim(),
        networkStatus: track === 'network' ? bcpStatus : 'Not Started',
        networkMonth: track === 'network' ? months[monthNumber - 1] : '',
        networkMonthNum: track === 'network' ? monthNumber : null,
        networkDate: track === 'network' ? date : '',
        networkCRQ: track === 'network' ? String(formData.get('crq') || '').trim() : '',
        networkRemarks: track === 'network' ? String(formData.get('notes') || '').trim() : '',
        serverStatus: track === 'server' ? bcpStatus : 'Not Started',
        serverMonth: track === 'server' ? months[monthNumber - 1] : '',
        serverMonthNum: track === 'server' ? monthNumber : null,
        serverDate: track === 'server' ? date : '',
        serverCRQ: track === 'server' ? String(formData.get('crq') || '').trim() : '',
        serverRemarks: track === 'server' ? String(formData.get('notes') || '').trim() : ''
      };
      newSite.overallStatus = overallStatus(newSite);
      if (await saveSites([...sites, newSite])) {
        addingCalendarSite = false;
        selectedDate = date;
        calendarMonth = monthNumber - 1;
        render();
        showToast(`${siteName} was added to the ${filters.year} site and readiness records.`);
      }
      return;
    }

    if (event.target.id === 'monitoringForm' && editingScheduleEntry) {
      event.preventDefault();
      const formData = new FormData(event.target);
      const title = String(formData.get('title') || '').trim();
      const category = String(formData.get('category') || '');
      const status = String(formData.get('status') || '');
      const scheduledDate = String(formData.get('scheduledDate') || '');
      if (!title) {
        showToast('Enter an activity or monitoring title.');
        return;
      }
      if (!monitoringCategories.includes(category) || !monitoringStatuses.includes(status)) {
        showToast('Choose a valid category and status.');
        return;
      }
      if (!isValidDateInYear(scheduledDate, filters.year)) {
        showToast(`Choose a valid date in ${filters.year}.`);
        return;
      }
      const entry = {
        ...editingScheduleEntry,
        id: editingScheduleEntry.id || `monitoring-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        scheduledDate,
        title,
        location: String(formData.get('location') || '').trim(),
        category,
        crq: String(formData.get('crq') || '').trim(),
        status,
        notes: String(formData.get('notes') || '').trim()
      };
      if (await saveScheduleEntry(entry)) {
        editingScheduleEntry = null;
        render();
        showToast('CRQ / monitoring item saved.');
      }
      return;
    }

    if (event.target.id === 'scheduleForm' && schedulingDate) {
      event.preventDefault();
      const formData = new FormData(event.target);
      const [siteId, track] = String(formData.get('slot') || '').split('|');
      const date = String(formData.get('date') || '');
      const dateParts = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      const yearNumber = dateParts ? Number(dateParts[1]) : 0;
      const monthNumber = dateParts ? Number(dateParts[2]) : 0;
      const validDate = dateParts && yearNumber === Number(filters.year) && isValidDateInYear(date, filters.year);
      const site = sites.find((item) => item.id === siteId);
      if (!site || !['network', 'server'].includes(track)) {
        showToast('Choose an available site and BCP track.');
        return;
      }
      if (!validDate) {
        showToast(`Choose a valid date in ${filters.year}.`);
        return;
      }
      const dateKey = `${track}Date`;
      if (site[dateKey] || site[`${track}Status`] === 'Completed') {
        showToast('That site and BCP track is no longer available to schedule.');
        return;
      }
      const monthKey = `${track}Month`;
      const monthNumberKey = `${track}MonthNum`;
      const crqKey = `${track}CRQ`;
      const remarksKey = `${track}Remarks`;
      const updated = sites.map((item) => item.id === siteId ? {
        ...item,
        [dateKey]: date,
        [monthKey]: months[monthNumber - 1],
        [monthNumberKey]: monthNumber,
        [crqKey]: String(formData.get('crq') || '').trim() || item[crqKey] || '',
        [remarksKey]: String(formData.get('remarks') || '').trim() || item[remarksKey] || ''
      } : item);
      if (await saveSites(updated)) {
        schedulingDate = null;
        selectedDate = date;
        calendarMonth = monthNumber - 1;
        render();
        showToast(`Schedule added for ${site.site} on ${date}.`);
      }
      return;
    }
    if (event.target.id !== 'siteForm' || !editingSite) return;
    event.preventDefault();
    const formData = new FormData(event.target);
    for (const [key, value] of formData.entries()) editingSite[key] = value;
    editingSite.networkMonthNum = editingSite.networkDate ? Number(editingSite.networkDate.slice(5,7)) : editingSite.networkMonthNum;
    editingSite.serverMonthNum = editingSite.serverDate ? Number(editingSite.serverDate.slice(5,7)) : editingSite.serverMonthNum;
    editingSite.overallStatus = overallStatus(editingSite);
    const savedName = editingSite.site;
    const saved = await saveSites(sites.map((site) => site.id === editingSite.id ? { ...editingSite } : site));
    editingSite = null;
    render();
    if (saved) showToast(`Saved updates for ${savedName}.`);
  });

  window.addEventListener('storage', (event) => {
    if (!event.newValue) return;
    if (event.key === SCHEDULE_STORAGE_KEY) {
      try {
        const next = JSON.parse(event.newValue);
        if (Array.isArray(next)) { scheduleEntries = next; render(); }
      } catch (error) {
        console.error('Received invalid synchronized monitoring data:', error);
      }
      return;
    }
    if (event.key !== STORAGE_KEY) return;
    try {
      const next = JSON.parse(event.newValue);
      if (Array.isArray(next)) { sites = next; render(); }
    } catch (error) {
      console.error('Received invalid synchronized site data:', error);
    }
  });

  if ('BroadcastChannel' in window) {
    try {
      const channel = new BroadcastChannel('bcp_realtime_sync_channel');
      channel.onmessage = (event) => {
        if (event.data && event.data.type === 'SITES_UPDATED' && Array.isArray(event.data.payload)) {
          sites = event.data.payload;
          render();
        } else if (event.data && event.data.type === 'SCHEDULES_UPDATED' && Array.isArray(event.data.payload)) {
          scheduleEntries = event.data.payload;
          render();
        }
      };
    } catch (error) {
      console.error('Cross-tab synchronization is unavailable:', error);
    }
  }

  render();
  connectToDatabase();
})();
