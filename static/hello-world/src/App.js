import React, {
    useState,
    useEffect,
    useCallback,
    useMemo
} from 'react';

import { invoke, router } from '@forge/bridge';

import './style.css';

// =====================================================
// DATE UTILITIES
// =====================================================

function formatDate(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');

    return `${year}-${month}-${day}`;
}

function addDays(date, amount) {
    const result = new Date(date);
    result.setDate(result.getDate() + amount);
    return result;
}

function isSameDay(first, second) {
    return (
        first.getFullYear() === second.getFullYear() &&
        first.getMonth() === second.getMonth() &&
        first.getDate() === second.getDate()
    );
}

function getDateNumber(dateString) {
    const [year, month, day] = dateString.split('-').map(Number);

    return Math.floor(
        Date.UTC(year, month - 1, day) / 86400000
    );
}

// =====================================================
// MAIN APP
// =====================================================

function App() {

    const [currentMonth, setCurrentMonth] = useState(() => {
        const today = new Date();

        return new Date(
            today.getFullYear(),
            today.getMonth(),
            1
        );
    });

    const [events, setEvents] = useState([]);

    const [loading, setLoading] = useState(false);

    const [error, setError] = useState('');

    const [googleResult, setGoogleResult] = useState('');

    const [googleLoading, setGoogleLoading] = useState(false);

    const [outlookResult, setOutlookResult] = useState('');

    const [outlookLoading, setOutlookLoading] = useState(false);

    const [backendResult, setBackendResult] = useState('');

    const [backendLoading, setBackendLoading] = useState(false);

    const [syncLoading, setSyncLoading] = useState(false);

    const [syncResult, setSyncResult] = useState(null);

    const [outlookSyncLoading, setOutlookSyncLoading] = useState(false);

    const [outlookSyncResult, setOutlookSyncResult] = useState(null);

    // =================================================
    // CALENDAR RANGE
    // =================================================

    const calendarStart = useMemo(() => {
        const firstDay = new Date(
            currentMonth.getFullYear(),
            currentMonth.getMonth(),
            1
        );

        firstDay.setDate(
            firstDay.getDate() - firstDay.getDay()
        );

        return firstDay;

    }, [currentMonth]);

    const calendarEnd = useMemo(() => {
        return addDays(calendarStart, 42);

    }, [calendarStart]);

    // =================================================
    // FETCH JIRA EVENTS
    // =================================================

    const fetchEvents = useCallback(async () => {
        setLoading(true);
        setError('');

        try {
            const result = await invoke(
                'getCalendarEvents',
                {
                    start: formatDate(calendarStart),
                    end: formatDate(calendarEnd)
                }
            );

            console.log('Calendar events:', result);

            setEvents(
                Array.isArray(result) ? result : []
            );

        } catch (err) {
            console.error('Calendar error:', err);

            setError(
                err?.message ||
                'Unable to load Jira calendar events.'
            );

            setEvents([]);

        } finally {
            setLoading(false);
        }

    }, [calendarStart, calendarEnd]);

    // =================================================
    // LOAD EVENTS
    // =================================================

    useEffect(() => {
        fetchEvents();
    }, [fetchEvents]);

    // =================================================
    // GET EVENTS FOR A DAY
    // =================================================

    function getEventsForDay(day) {
        const selectedDate = formatDate(day);

        return events.filter((event) => {
            return (
                event.start <= selectedDate &&
                selectedDate < event.end
            );
        });
    }

    // =================================================
    // OPEN SPECIFIC JIRA ISSUE
    // =================================================

    async function openJiraIssue(issueKey) {
        console.log('Clicked Jira issue:', issueKey);

        if (!issueKey) {
            setError(
                'Unable to open Jira issue: issue key is missing.'
            );

            return;
        }

        try {
            await router.navigate({
                target: 'issue',
                issueKey: issueKey
            });

        } catch (err) {
            console.error(
                'Unable to navigate to Jira issue:',
                err
            );

            setError(
                `Unable to open ${issueKey}. Please try again.`
            );
        }
    }

    // =================================================
    // PREVIOUS MONTH
    // =================================================

    function previousMonth() {
        setCurrentMonth((previous) => {
            return new Date(
                previous.getFullYear(),
                previous.getMonth() - 1,
                1
            );
        });
    }

    // =================================================
    // NEXT MONTH
    // =================================================

    function nextMonth() {
        setCurrentMonth((previous) => {
            return new Date(
                previous.getFullYear(),
                previous.getMonth() + 1,
                1
            );
        });
    }

    // =================================================
    // TODAY
    // =================================================

    function goToToday() {
        const today = new Date();

        setCurrentMonth(
            new Date(
                today.getFullYear(),
                today.getMonth(),
                1
            )
        );
    }

    // =================================================
    // MONTH NAME
    // =================================================

    const monthName = currentMonth.toLocaleDateString(
        'en-US',
        {
            month: 'long',
            year: 'numeric'
        }
    );

    // =================================================
    // GENERATE CALENDAR DAYS
    // =================================================

    const calendarDays = useMemo(() => {
        return Array.from(
            { length: 42 },
            (_, index) => addDays(calendarStart, index)
        );

    }, [calendarStart]);

    // =====================================================
    // GENERATE WEEKLY EVENT POSITIONS
    // =====================================================

    const calendarWeeks = useMemo(() => {
        const weeks = [];

        for (let i = 0; i < 6; i++) {
            const weekDays = calendarDays.slice(
                i * 7,
                (i + 1) * 7
            );

            const weekStart = formatDate(weekDays[0]);

            const weekStartNumber = getDateNumber(weekStart);

            const segments = events
                .map((event) => {
                    const eventStart = getDateNumber(event.start);
                    const eventEnd = getDateNumber(event.end);

                    const startOffset = Math.max(
                        0,
                        eventStart - weekStartNumber
                    );

                    const endOffset = Math.min(
                        7,
                        eventEnd - weekStartNumber
                    );

                    if (endOffset <= startOffset) {
                        return null;
                    }

                    return {
                        ...event,
                        startOffset,
                        endOffset,
                        span: endOffset - startOffset
                    };
                })
                .filter(Boolean)
                .sort((a, b) => {
                    return (
                        a.startOffset - b.startOffset ||
                        b.span - a.span
                    );
                });

            // Assign separate lanes to overlapping events.
            const laneEnds = [];

            const positionedEvents = segments.map((event) => {
                let lane = laneEnds.findIndex(
                    (end) => end <= event.startOffset
                );

                if (lane === -1) {
                    lane = laneEnds.length;
                }

                laneEnds[lane] = event.endOffset;

                return {
                    ...event,
                    lane
                };
            });

            weeks.push({
                weekDays,
                events: positionedEvents,
                laneCount: Math.max(3, laneEnds.length)
            });
        }

        return weeks;

    }, [calendarDays, events]);

    // =================================================
    // TEST GOOGLE CONNECTION
    // =================================================

    async function testGoogleConnection() {
        setGoogleLoading(true);
        setGoogleResult('Checking Google connection...');
        setError('');

        try {
            const result = await invoke(
                'testGoogleConnection'
            );

            console.log('Google response:', result);

            setGoogleResult(
                JSON.stringify(result, null, 2)
            );

        } catch (err) {
            console.error('Google connection failed:', err);

            setGoogleResult(
                `Error: ${err?.message || 'Google connection failed.'}`
            );

        } finally {
            setGoogleLoading(false);
        }
    }

    // =================================================
    // TEST MICROSOFT OUTLOOK CONNECTION
    // =================================================

    async function testOutlookConnection() {
        setOutlookLoading(true);
        setOutlookResult('Checking Microsoft Outlook connection...');
        setError('');

        try {
            const result = await invoke(
                'testMicrosoftConnection'
            );

            console.log('Microsoft response:', result);

            setOutlookResult(
                JSON.stringify(result, null, 2)
            );
        } catch (err) {
            console.error('Microsoft connection failed:', err);

            setOutlookResult(
                `Error: ${err?.message || 'Microsoft connection failed.'}`
            );
        } finally {
            setOutlookLoading(false);
        }
    }

    // =================================================
    // TEST BACKEND AUTHENTICATION
    // =================================================

    async function testBackendConnection() {
        setBackendLoading(true);
        setBackendResult('Testing backend authentication...');
        setError('');

        try {
            const result = await invoke(
                'testBackendAuthentication'
            );

            console.log('Backend authentication response:', result);

            setBackendResult(
                JSON.stringify(result, null, 2)
            );

        } catch (err) {
            console.error('Backend authentication failed:', err);

            setBackendResult(
                `Error: ${err?.message || 'Backend authentication failed.'}`
            );

        } finally {
            setBackendLoading(false);
        }
    }

    // =================================================
    // SYNC GOOGLE CALENDAR
    // =================================================

    async function syncGoogleCalendar() {
        setSyncLoading(true);
        setSyncResult(null);
        setError('');

        try {
            console.log('Starting Google Calendar synchronization...');

            const result = await invoke(
                'syncGoogleCalendar'
            );

            console.log('Google Calendar sync result:', result);

            if (!result?.success) {
                throw new Error(
                    result?.message || 'Synchronization failed.'
                );
            }

            setSyncResult(result);

        } catch (err) {
            console.error('Google Calendar sync failed:', err);

            setError(
                err?.message ||
                'Unable to synchronize Google Calendar.'
            );

        } finally {
            setSyncLoading(false);
        }
    }

    // =================================================
    // SYNC MICROSOFT OUTLOOK CALENDAR
    // =================================================

    async function syncOutlookCalendar() {
        setOutlookSyncLoading(true);
        setOutlookSyncResult(null);
        setError('');

        try {
            const result = await invoke(
                'syncOutlookCalendar'
            );

            if (!result?.success) {
                throw new Error(
                    result?.message || 'Synchronization failed.'
                );
            }

            setOutlookSyncResult(result);
        } catch (err) {
            console.error('Outlook Calendar sync failed:', err);

            setError(
                err?.message ||
                'Unable to synchronize Outlook Calendar.'
            );
        } finally {
            setOutlookSyncLoading(false);
        }
    }

    // =================================================
    // RENDER
    // =================================================

    return (
        <div className="calendar-container">

            {/* HEADER */}

            <div className="calendar-header">

                <div className="header-title">

                    <h1>
                        Space Calendar for Jira
                    </h1>

                    <p>
                        View your Jira issues by Start date
                        and Due date.
                    </p>

                </div>

                <div className="header-buttons">

                    <button
                        type="button"
                        onClick={testGoogleConnection}
                        disabled={
                            googleLoading ||
                            syncLoading ||
                            outlookLoading ||
                            outlookSyncLoading ||
                            backendLoading
                        }
                        className="secondary-button"
                    >
                        {googleLoading
                            ? 'Connecting...'
                            : 'Test Google Connection'}
                    </button>

                    <button
                        type="button"
                        onClick={testOutlookConnection}
                        disabled={
                            googleLoading ||
                            syncLoading ||
                            outlookLoading ||
                            outlookSyncLoading ||
                            backendLoading
                        }
                        className="secondary-button"
                    >
                        {outlookLoading
                            ? 'Connecting...'
                            : 'Test Outlook Connection'}
                    </button>

                    <button
                        type="button"
                        onClick={testBackendConnection}
                        disabled={
                            backendLoading ||
                            googleLoading ||
                            syncLoading ||
                            outlookLoading ||
                            outlookSyncLoading
                        }
                        className="secondary-button"
                    >
                        {backendLoading
                            ? 'Testing Backend...'
                            : 'Test Backend Connection'}
                    </button>

                    <button
                        type="button"
                        onClick={syncGoogleCalendar}
                        disabled={
                            syncLoading ||
                            googleLoading ||
                            outlookLoading ||
                            outlookSyncLoading
                        }
                        className="primary-button"
                    >
                        {syncLoading
                            ? 'Syncing Google Calendar...'
                            : 'Sync Google Calendar'}
                    </button>

                    <button
                        type="button"
                        onClick={syncOutlookCalendar}
                        disabled={
                            syncLoading ||
                            googleLoading ||
                            outlookLoading ||
                            outlookSyncLoading
                        }
                        className="primary-button"
                    >
                        {outlookSyncLoading
                            ? 'Syncing Outlook Calendar...'
                            : 'Sync Outlook Calendar'}
                    </button>

                    <button
                        className="secondary-button"
                        onClick={goToToday}
                    >
                        Today
                    </button>

                    <button
                        className="secondary-button navigation-button"
                        onClick={previousMonth}
                        title="Previous month"
                    >
                        ❮
                    </button>

                    <button
                        className="secondary-button navigation-button"
                        onClick={nextMonth}
                        title="Next month"
                    >
                        ❯
                    </button>

                    <button
                        className="primary-button"
                        onClick={fetchEvents}
                        disabled={loading}
                    >
                        {loading ? 'Loading...' : 'Refresh'}
                    </button>

                </div>

            </div>

            {/* GOOGLE CONNECTION RESULT */}

            {googleResult && (
                <pre style={{
                    padding: '15px',
                    margin: '15px 0',
                    backgroundColor: '#f4f5f7',
                    color: '#172b4d',
                    borderRadius: '6px',
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere'
                }}>
                    {googleResult}
                </pre>
            )}

            {/* OUTLOOK CONNECTION RESULT */}

            {outlookResult && (
                <pre style={{
                    padding: '15px',
                    margin: '15px 0',
                    backgroundColor: '#f4f5f7',
                    color: '#172b4d',
                    borderRadius: '6px',
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere'
                }}>
                    {outlookResult}
                </pre>
            )}

            {/* BACKEND CONNECTION RESULT */}

            {backendResult && (
                <pre style={{
                    padding: '15px',
                    margin: '15px 0',
                    backgroundColor: '#f4f5f7',
                    color: '#172b4d',
                    borderRadius: '6px',
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere'
                }}>
                    {backendResult}
                </pre>
            )}

            {/* GOOGLE SYNC RESULT */}

            {syncResult && (
                <div style={{
                    padding: '16px',
                    margin: '15px 0',
                    backgroundColor: '#e3fcef',
                    color: '#164b35',
                    borderRadius: '6px'
                }}>

                    <h3 style={{ marginTop: 0 }}>
                        Google Calendar synchronized successfully!
                    </h3>

                    <p>
                        <strong>Jira user:</strong>{' '}
                        {syncResult.jiraUser}
                    </p>

                    <p>
                        <strong>Google account:</strong>{' '}
                        {syncResult.googleEmail}
                    </p>

                    <div style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: '20px'
                    }}>
                        <span>
                            <strong>{syncResult.totalIssues}</strong>{' '}
                            Eligible tickets
                        </span>

                        <span>
                            <strong>{syncResult.created}</strong>{' '}
                            Created
                        </span>

                        <span>
                            <strong>{syncResult.updated}</strong>{' '}
                            Updated
                        </span>

                        <span>
                            <strong>{syncResult.deleted}</strong>{' '}
                            Deleted
                        </span>
                    </div>

                    <p>
                        <strong>Last sync:</strong>{' '}
                        {new Date(syncResult.lastSync).toLocaleString()}
                    </p>

                    <a
                        href={syncResult.calendarUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        Open Google Calendar
                    </a>

                </div>
            )}

            {/* OUTLOOK SYNC RESULT */}

            {outlookSyncResult && (
                <div style={{
                    padding: '16px',
                    margin: '15px 0',
                    backgroundColor: '#e3fcef',
                    color: '#164b35',
                    borderRadius: '6px'
                }}>
                    <h3 style={{ marginTop: 0 }}>
                        Outlook Calendar synchronized successfully!
                    </h3>

                    <p>
                        <strong>Jira user:</strong>{' '}
                        {outlookSyncResult.jiraUser}
                    </p>

                    <p>
                        <strong>Outlook account:</strong>{' '}
                        {outlookSyncResult.microsoftEmail}
                    </p>

                    <div style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: '20px'
                    }}>
                        <span>
                            <strong>{outlookSyncResult.totalIssues}</strong>{' '}
                            Eligible tickets
                        </span>
                        <span>
                            <strong>{outlookSyncResult.created}</strong>{' '}
                            Created
                        </span>
                        <span>
                            <strong>{outlookSyncResult.updated}</strong>{' '}
                            Updated
                        </span>
                        <span>
                            <strong>{outlookSyncResult.deleted}</strong>{' '}
                            Deleted
                        </span>
                    </div>

                    <p>
                        <strong>Last sync:</strong>{' '}
                        {new Date(outlookSyncResult.lastSync).toLocaleString()}
                    </p>
                </div>
            )}

            {/* MONTH TITLE */}

            <h2 className="month-title">
                {monthName}
            </h2>

            {/* LOADING */}

            {loading && (
                <div className="loading-message">
                    Loading Jira issues...
                </div>
            )}

            {/* ERROR */}

            {error && (
                <div className="error-message">
                    {error}
                </div>
            )}

            {/* CALENDAR */}

            <div className="calendar-grid">

                {/* WEEKDAY HEADER */}

                <div className="calendar-weekdays">

                    {[
                        'Sun',
                        'Mon',
                        'Tue',
                        'Wed',
                        'Thu',
                        'Fri',
                        'Sat'
                    ].map((day) => (
                        <div
                            key={day}
                            className="weekday-header"
                        >
                            {day}
                        </div>
                    ))}

                </div>

                {/* WEEK ROWS */}

                {calendarWeeks.map((week, weekIndex) => (

                    <div
                        key={weekIndex}
                        className="calendar-week"
                        style={{
                            gridTemplateRows:
                                `30px repeat(${week.laneCount}, 26px)`
                        }}
                    >

                        {/* DAY CELLS */}

                        {week.weekDays.map((day, dayIndex) => {

                            const isCurrentMonth =
                                day.getMonth() === currentMonth.getMonth();

                            const isToday = isSameDay(
                                day,
                                new Date()
                            );

                            return (
                                <div
                                    key={formatDate(day)}
                                    className={[
                                        'calendar-day',
                                        !isCurrentMonth ? 'other-month' : '',
                                        isToday ? 'today' : ''
                                    ].join(' ')}
                                    style={{
                                        gridColumn: dayIndex + 1,
                                        gridRow: '1 / -1'
                                    }}
                                >

                                    <div className="date-number">
                                        {day.getDate()}
                                    </div>

                                </div>
                            );
                        })}

                        {/* CONTINUOUS EVENT TILES */}

                        {week.events.map((event) => {

                            const issueKey =
                                event.extendedProps?.issueKey ||
                                event.id;

                            return (
                                <button
                                    key={`${event.id}-${weekIndex}`}
                                    type="button"
                                    className="calendar-event"
                                    style={{
                                        gridColumn:
                                            `${event.startOffset + 1} / span ${event.span}`,

                                        gridRow: event.lane + 2
                                    }}
                                    title={`Click to open ${issueKey}`}
                                    onClick={() => openJiraIssue(issueKey)}
                                >
                                    {event.title}
                                </button>
                            );
                        })}

                    </div>
                ))}

            </div>

            {/* FOOTER */}

            <div className="calendar-footer">

                Jira fields used:

                <strong> customfield_10015 </strong>
                (Start date) and

                <strong> duedate </strong>
                (Due date).

                <span className="footer-hint">
                    Click an event to open its Jira issue.
                </span>

            </div>

        </div>
    );
}

export default App;