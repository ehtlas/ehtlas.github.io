(() => {
    const $ = id => document.getElementById(id);
    const endpoint = document.querySelector('meta[name="weather-endpoint"]').content.trim();
    const fmt = (n, unit = '°') => n === null || n === undefined ? '—' : `${Number(n).toFixed(1).replace(/\.0$/, '')}${unit}`;
    const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const prettyDate = key => `${Number(key.slice(4, 6))}.${Number(key.slice(6, 8))}`;
    const kstKey = date => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date).replaceAll('-', '');
    function condition(pty, sky) {
        if (pty !== null && pty !== undefined && pty > 0) return ({ 1: ['☂', '비'], 2: ['☂', '비·눈'], 3: ['❄', '눈'], 4: ['☂', '소나기'], 5: ['☂', '빗방울'], 6: ['❄', '빗방울·눈날림'], 7: ['❄', '눈날림'] })[pty] || ['☂', '강수'];
        return ({ 1: ['☀', '맑음'], 3: ['⛅', '구름 많음'], 4: ['☁', '흐림'] })[sky] || ['◌', '하늘 정보 없음'];
    }
    function sampleWeather({ view }) {
        const now = new Date();
        const dayMs = 86400000;
        const dateAt = offset => kstKey(new Date(now.getTime() + offset * dayMs));
        if (view === 'week') {
            const weekday = new Date(now.getTime() + 9 * 3600000).getUTCDay();
            const monday = weekday === 0 ? 1 : weekday === 6 ? 2 : 1 - weekday;
            const conditions = ['맑음', '구름 많음', '흐림', '비', '맑음'];
            return { days: conditions.map((description, index) => ({
                date: dateAt(monday + index), weekday: '월화수목금'[index],
                min: [-4, -3, -2, 2, 0][index], max: [6, 8, 7, 9, 10][index],
                pop: [0, 20, 30, 70, 10][index], descriptions: [description], source: '예시 예보'
            })) };
        }
        const day = (dayOffset, low, high, sky, pop) => ({
            date: dateAt(dayOffset), min: low, max: high, pop, rangeType: 'daily',
            hours: Array.from({ length: 24 }, (_, hour) => {
                const warmth = (1 + Math.cos((hour - 15) * Math.PI / 12)) / 2;
                return { hour, temp: Math.round((low + (high - low) * warmth) * 10) / 10,
                    sky, pty: 0, pop, rain: '강수 없음' };
            })
        });
        const history = day(-1, -5, 6, 1, 0);
        history.hours = history.hours.filter(({ hour }) => hour >= 6 && hour <= 21);
        const temps = history.hours.map(({ temp }) => temp);
        const today = day(0, -2, 9, 3, 20);
        const localHour = new Date(now.getTime() + 9 * 3600000).getUTCHours();
        return {
            todayKey: dateAt(0), generatedAt: now.toISOString(), warnings: [],
            yesterday: { ...history, min: Math.min(...temps), max: Math.max(...temps), count: temps.length },
            today, tomorrow: day(1, -1, 10, 1, 0),
            current: { date: dateAt(0), time: String(localHour).padStart(2, '0') + '00',
                temp: today.hours[localHour].temp, humidity: 58, wind: 2.4, rain: 0, pty: 0 }
        };
    }
    let data, selectedDay = 'today', active, timer;
    function dayCard(id, info) {
        const labels = { yesterday: '어제', today: '오늘', tomorrow: '내일' };
        const valid = info?.hours?.filter(h => h.temp !== null) ?? [];
        const noon = info?.hours?.find(h => h.hour === 12) ?? info?.hours?.find(h => h.temp !== null);
        const [icon, description] = id === 'yesterday' ? ['◷', valid.length ? '정시 관측 기록' : '관측 수신 대기'] : condition(noon?.pty, noon?.sky);
        const note = id === 'yesterday'
            ? `서초 AWS · ${info?.count ?? 0}/16시간`
            : `${info?.rangeType === 'daily' ? '일 최저·최고 예보' : '수신된 시간의 기온 범위'} · 강수확률 최대 ${fmt(info?.pop, '%')}`;
        $(id).innerHTML = `<div class="day-top"><h2>${labels[id]}<span class="badge">${id === 'yesterday' ? '실측' : '예보'}</span></h2><time>${info?.date ? prettyDate(info.date) : '—'}</time></div><p class="day-condition"><span aria-hidden="true">${icon}</span>${escape(description)}</p><div class="range"><div class="low"><small>최저</small>${fmt(info?.min)}</div><div class="high"><small>최고</small>${fmt(info?.max)}</div></div><p class="day-note">${note}</p>`;
    }
    function renderWeek(next) {
        $('week').innerHTML = next.days.map(day => {
            const description = day.descriptions?.join(' / ') || (day.sky != null || day.pty > 0 ? condition(day.pty, day.sky)[1] : '');
            return `<article class="week-day"><h3>${prettyDate(day.date)} (${day.weekday})</h3>
                ${description ? `<p>${escape(description)}</p>` : ''}
                <p>최저 ${fmt(day.min)} · 최고 ${fmt(day.max)}</p><p>강수확률 ${fmt(day.pop, '%')}</p>
                <p class="week-source">${escape(day.source)}</p></article>`;
        }).join('');
        $('week-status').textContent = next.days.some(day => day.source === '예보 미수신') ? '일부 날짜의 예보를 받지 못했습니다.' : '';
    }
    function hourly() {
        const hours = data?.[selectedDay]?.hours ?? [];
        $('hourly').innerHTML = hours.length ? hours.map(h => {
            const [icon, text] = condition(h.pty, h.sky);
            return `<article class="hour"><time>${String(h.hour).padStart(2, '0')}시</time><p class="symbol" role="img" aria-label="${text}">${icon}</p><strong>${fmt(h.temp)}</strong><p class="pop">강수 ${fmt(h.pop, '%')}</p><p class="rain">${escape(h.rain ?? '강수량 미수신')}</p></article>`;
        }).join('') : '수신된 시간별 예보가 없습니다.';
    }
    function chart() {
        const series = [data?.yesterday, data?.today, data?.tomorrow];
        const values = series.flatMap(s => s?.hours?.map(h => h.temp).filter(n => n !== null) ?? []);
        if (!values.length) { $('chart').textContent = '수신된 기온 데이터가 없습니다.'; return; }
        const low = Math.floor((Math.min(...values) - 2) / 5) * 5;
        const high = Math.max(low + 10, Math.ceil((Math.max(...values) + 2) / 5) * 5);
        const x = hour => 40 + hour / 23 * 900;
        const y = temp => 180 - (temp - low) / (high - low) * 155;
        let svg = `<svg viewBox="0 0 960 215" role="img" aria-label="어제 정시 실측, 오늘과 내일 시간별 예보 기온 비교"><title>시간별 기온 비교</title>`;
        for (let i = 0; i <= 4; i++) {
            const temp = low + (high - low) * i / 4;
            svg += `<line class="grid" x1="40" x2="940" y1="${y(temp)}" y2="${y(temp)}"/><text x="26" y="${y(temp) + 4}" text-anchor="end">${fmt(temp)}</text>`;
        }
        for (const hour of [0, 3, 6, 9, 12, 15, 18, 21, 23]) svg += `<text x="${x(hour)}" y="207" text-anchor="middle">${hour}시</text>`;
        series.forEach((s, i) => {
            const colors = ['#a1ada9', '#26715d', '#d68e4c'];
            const byHour = new Map(s?.hours?.map(h => [h.hour, h.temp]) ?? []);
            let path = '', previous = false;
            for (let hour = 0; hour < 24; hour++) {
                const temp = byHour.get(hour);
                if (temp === null || temp === undefined) { previous = false; continue; }
                path += `${previous ? 'L' : 'M'}${x(hour)},${y(temp)} `;
                previous = true;
                svg += `<circle cx="${x(hour)}" cy="${y(temp)}" r="2.5" fill="${colors[i]}"><title>${['어제 실측', '오늘 예보', '내일 예보'][i]} ${hour}시 ${fmt(temp)}</title></circle>`;
            }
            svg += `<path d="${path}" fill="none" stroke="${colors[i]}" stroke-width="${i === 1 ? 3 : 2}" ${i === 0 ? 'stroke-dasharray="5 5"' : ''} stroke-linecap="round" stroke-linejoin="round"/>`;
        });
        $('chart').innerHTML = svg + '</svg>';
    }
    function render() {
        $('current-temp').textContent = fmt(data.current.temp);
        const currentHour = Number(data.current.time.slice(0, 2));
        const sky = data.today.hours.find(h => h.hour === currentHour)?.sky;
        const [icon, text] = condition(data.current.pty, sky);
        $('current-icon').textContent = icon;
        $('current-condition').textContent = data.current.temp === null ? '실황 수신 대기' : text;
        $('humidity').textContent = fmt(data.current.humidity, '%');
        $('wind').textContent = fmt(data.current.wind, ' m/s');
        $('rain').textContent = fmt(data.current.rain, ' mm');
        $('observed-at').textContent = data.current.temp === null ? '초단기실황 미수신' :
            `${prettyDate(data.current.date)} ${data.current.time.slice(0, 2)}시 실황 · 하늘 상태는 예보`;
        const yesterday = data.yesterday.hours.find(h => h.hour === currentHour)?.temp;
        if (data.current.date === data.todayKey && yesterday !== null && yesterday !== undefined && data.current.temp !== null) {
            const difference = data.current.temp - yesterday;
            $('comparison').textContent = Math.abs(difference) < .1 ? '어제 같은 시각과 기온이 같아요.' : `어제 같은 시각보다 ${fmt(Math.abs(difference))} ${difference > 0 ? '높아요' : '낮아요'}.`;
        } else $('comparison').textContent = '어제 같은 시각의 AWS 비교 자료가 없습니다.';
        ['yesterday', 'today', 'tomorrow'].forEach(id => dayCard(id, data[id]));
        $('updated').textContent = endpoint
            ? `${new Date(data.generatedAt).toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false })} 수신 · KST`
            : '한국 표준시 · KST';
        $('notice').hidden = !endpoint;
        if (endpoint) $('notice').textContent = `단기예보 요청 기준 ${prettyDate(data.forecastIssue.base_date)} ${data.forecastIssue.base_time.slice(0, 2)}시${data.warnings.length ? ' · ' + data.warnings.join(' / ') : ''}`;
        chart(); hourly();
    }
    function reset() {
        data = undefined;
        $('current-temp').textContent = '—°';
        $('current-icon').textContent = '◌';
        $('current-condition').textContent = '확인 중';
        ['humidity', 'wind', 'rain'].forEach(id => $(id).textContent = '—');
        $('comparison').textContent = '';
        $('observed-at').textContent = '초단기실황 · 관측 대기';
        $('updated').textContent = '한국 표준시 · KST';
        $('notice').hidden = true;
        ['yesterday', 'today', 'tomorrow'].forEach((id, i) => dayCard(id, {
            date: kstKey(new Date(Date.now() + (i - 1) * 86400000)),
            count: 0
        }));
        $('chart').textContent = '기온 데이터를 기다리고 있습니다.';
        $('hourly').textContent = '예보를 불러오는 중입니다.';
    }
    async function loadWeather(params, signal) {
        if (!endpoint) return sampleWeather(params);
        const url = new URL(endpoint, location.origin);
        for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
        const response = await fetch(url, { signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error ?? 'upstream_unavailable');
        return result;
    }
    async function refreshWeek(controller) {
        try {
            const next = await loadWeather({ view: 'week' }, controller.signal);
            if (active === controller) renderWeek(next);
        } catch (error) {
            if (active !== controller || (controller.signal.aborted && controller.signal.reason !== 'timeout')) return;
            $('week-status').textContent = $('week').childElementCount ? '마지막으로 수신한 주간 예보를 표시합니다.' :
                error.message === 'not_configured' ? '날씨 API 연결 대기 중입니다.' : '주간 예보를 불러오지 못했습니다.';
        }
    }
    async function refresh() {
        active?.abort();
        const controller = new AbortController();
        active = controller;
        $('weather').setAttribute('aria-busy', 'true');
        $('refresh').disabled = true;
        $('date').textContent = new Date().toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
        if (data && data.todayKey !== kstKey(new Date())) reset();
        $('status').textContent = endpoint ? '기상청 날씨를 불러오고 있습니다.' : '예시 데이터를 표시하고 있습니다.';
        const timeout = setTimeout(() => controller.abort('timeout'), 45000);
        const weekly = refreshWeek(controller);
        try {
            const next = await loadWeather({}, controller.signal);
            if (active !== controller) return;
            data = next;
            render();
            $('status').textContent = endpoint
                ? (data.warnings.length ? '일부 자료가 아직 도착하지 않았습니다.' : '기상청 최신 자료를 확인했습니다.')
                : '예시 데이터를 표시하고 있습니다.';
        } catch (error) {
            if (active !== controller || (controller.signal.aborted && controller.signal.reason !== 'timeout')) return;
            $('status').textContent = error.message === 'not_configured' ? '날씨 서비스 연결을 준비하고 있습니다.' : '날씨를 불러오지 못했습니다. 잠시 후 새로고침해 주세요.';
            $('notice').hidden = false;
            $('notice').textContent = data ? '마지막으로 수신한 자료를 표시 중입니다. 최신 날씨와 다를 수 있습니다.' : error.message === 'not_configured' ? '날씨 API 주소가 연결되면 자동으로 실제 관측과 예보가 표시됩니다.' : '기상청 연결 또는 API 설정을 확인해야 합니다. 수신되지 않은 값은 표시하지 않습니다.';
            if (!data) { $('chart').textContent = '날씨 연결 후 기온 그래프가 표시됩니다.'; $('hourly').textContent = '수신된 시간별 예보가 없습니다.'; $('current-condition').textContent = '연결 대기'; }
        } finally {
            await weekly;
            clearTimeout(timeout);
            if (active === controller) { $('refresh').disabled = false; $('weather').setAttribute('aria-busy', 'false'); }
        }
    }
    $('refresh').addEventListener('click', refresh);
    document.querySelectorAll('[data-day]').forEach(button => button.addEventListener('click', () => {
        selectedDay = button.dataset.day;
        document.querySelectorAll('[data-day]').forEach(tab => tab.setAttribute('aria-pressed', String(tab === button)));
        hourly(); $('hourly').scrollLeft = 0;
    }));
    function schedule() { clearInterval(timer); if (endpoint && !document.hidden) timer = setInterval(refresh, 300000); }
    $('weather-source').textContent = endpoint ? '자료 제공 · 기상청 API허브' : '화면 표시용 예시 데이터';
    document.addEventListener('visibilitychange', () => { if (document.hidden) { active?.abort(); clearInterval(timer); } else { refresh(); schedule(); } });
    reset(); refresh(); schedule();
})();
