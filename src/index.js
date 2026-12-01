
import Resolver from '@forge/resolver';
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { createHash } from 'crypto';

import {
    testBackendAuthentication as authenticateWithBackend
} from './backendAuth';

const resolver = new Resolver();

const START_DATE_FIELD = 'customfield_10015';
const DUE_DATE_FIELD = 'duedate';
const CALENDAR_TIME_ZONE = 'Asia/Kolkata';
const GOOGLE_PROVIDER = 'google';
const GOOGLE_REMOTE = 'google-apis';
const MICROSOFT_PROVIDER = 'microsoft';
const MICROSOFT_GRAPH_REMOTE = 'microsoft-graph';
const CALENDAR_NAME = 'Space Calendar for Jira';
const OUTLOOK_TIME_ZONE = 'India Standard Time';
const MICROSOFT_SCOPES = [
    'User.Read',
    'Calendars.ReadWrite',
    'offline_access'
];

// =====================================================
// DATE UTILITIES
// =====================================================

function isValidDate(value) {
    return typeof value === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function addOneDay(dateString) {
    const date = new Date(`${dateString}T00:00:00.000Z`);
    date.setUTCDate(date.getUTCDate() + 1);
    return date.toISOString().slice(0, 10);
}

function getTodayDate() {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: CALENDAR_TIME_ZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date());

    const values = {};

    for (const part of parts) {
        if (part.type !== 'literal') {
            values[part.type] = part.value;
        }
    }

    return `${values.year}-${values.month}-${values.day}`;
}

// =====================================================
// DESCRIPTION CONVERSION
// =====================================================

function convertDescription(description) {
    if (!description) return '';

    if (typeof description === 'string') {
        return description;
    }

    const result = [];

    function traverse(node) {
        if (!node || typeof node !== 'object') return;

        if (node.type === 'text' && node.text) {
            result.push(node.text);
        }

        if (node.type === 'hardBreak') {
            result.push('\n');
        }

        if (Array.isArray(node.content)) {
            node.content.forEach(traverse);
        }
    }

    traverse(description);
    return result.join('');
}

// =====================================================
// JIRA USER
// =====================================================

async function getCurrentJiraUser() {
    const response = await api.asUser().requestJira(
        route`/rest/api/3/myself`
    );

    if (!response.ok) {
        throw new Error(
            `Unable to identify Jira user: ${await response.text()}`
        );
    }

    const user = await response.json();

    if (!user.accountId) {
        throw new Error('Jira account ID is missing.');
    }

    return user;
}

// =====================================================
// FETCH ALL ASSIGNED JIRA ISSUES
// =====================================================

async function getAllAssignedIssues(accountId) {
    console.log('=== FETCHING ALL ASSIGNED JIRA ISSUES ===');

    const jql =
        `assignee = "${accountId}" ` +
        `AND cf[10015] IS NOT EMPTY ` +
        `AND duedate IS NOT EMPTY ` +
        'ORDER BY cf[10015] ASC';

    const fields = [
        'summary',
        'description',
        START_DATE_FIELD,
        DUE_DATE_FIELD,
        'assignee'
    ].join(',');

    const allIssues = [];
    let nextPageToken = null;

    do {
        const response = nextPageToken
            ? await api.asUser().requestJira(
                route`/rest/api/3/search/jql?jql=${jql}&fields=${fields}&maxResults=100&nextPageToken=${nextPageToken}`
            )
            : await api.asUser().requestJira(
                route`/rest/api/3/search/jql?jql=${jql}&fields=${fields}&maxResults=100`
            );

        if (!response.ok) {
            throw new Error(
                `Jira issue search failed: ${await response.text()}`
            );
        }

        const page = await response.json();

        allIssues.push(...(page.issues || []));
        nextPageToken = page.nextPageToken || null;

    } while (nextPageToken);

    const userIssues = allIssues.filter(issue =>
        issue.fields.assignee?.accountId === accountId
    );

    console.log('TOTAL ASSIGNED ISSUES:', userIssues.length);

    return userIssues;
}

// =====================================================
// BUILD GOOGLE EVENT
// =====================================================

function buildGoogleEvent(issue) {
    const start = issue.fields[START_DATE_FIELD];
    const due = issue.fields[DUE_DATE_FIELD];

    if (
        !isValidDate(start) ||
        !isValidDate(due) ||
        due < start ||
        due < getTodayDate()
    ) {
        return null;
    }

    const description = convertDescription(
        issue.fields.description
    );

    return {
        summary: `${issue.key}: ${issue.fields.summary || issue.key}`,

        description:
            `Jira Issue: ${issue.key}\n` +
            `Start Date: ${start}\n` +
            `Due Date: ${due}\n\n` +
            description,

        start: {
            date: start
        },

        end: {
            date: addOneDay(due)
        }
    };
}

// =====================================================
// GOOGLE AUTHENTICATION
// =====================================================

async function getGoogleClient() {
    const google = api.asUser().withProvider(
        GOOGLE_PROVIDER,
        GOOGLE_REMOTE
    );

    const requiredScopes = [
        'https://www.googleapis.com/auth/userinfo.email',
        'https://www.googleapis.com/auth/calendar.app.created'
    ];

    const hasRequiredScopes = await google.hasCredentials(
        requiredScopes
    );

    if (!hasRequiredScopes) {
        const account = await google.getAccount();

        const previouslyGrantedScopes =
            account?.scopes || [];

        const scopesToRequest = [
            ...new Set([
                ...previouslyGrantedScopes,
                ...requiredScopes
            ])
        ];

        console.log(
            'GOOGLE CALENDAR PERMISSION REQUIRED; REQUESTING CONSENT'
        );

        await google.requestCredentials(scopesToRequest);
    }

    return google;
}

// =====================================================
// GOOGLE API REQUEST WITH ERROR LOGGING
// =====================================================

async function googleRequest(google, path, options = {}) {
    const method = options.method || 'GET';

    const response = await google.fetch(path, {
        ...options,
        headers: {
            'Content-Type': 'application/json',
            ...(options.headers || {})
        }
    });

    const responseText = await response.text();

    let data = {};

    if (responseText) {
        try {
            data = JSON.parse(responseText);
        } catch {
            data = { message: responseText };
        }
    }

    if (!response.ok) {
        console.error('GOOGLE API REQUEST FAILED:', {
            method,
            path,
            status: response.status,
            response: data
        });

        const error = new Error(
            `Google API error ${response.status}: ${data.error?.message || data.message || responseText
            }`
        );

        error.status = response.status;
        error.googleResponse = data;
        error.method = method;
        error.path = path;

        throw error;
    }

    return data;
}

// =====================================================
// CREATE OR RETRIEVE GOOGLE CALENDAR
// =====================================================

async function getOrCreateGoogleCalendar(google, accountId) {
    const storageKey = `space-calendar:google:${accountId}`;

    let storedData = await kvs.get(storageKey);

    // STEP 1: CHECK EXISTING STORED CALENDAR

    if (storedData?.calendarId) {
        console.log(
            'CHECKING EXISTING GOOGLE CALENDAR:',
            storedData.calendarId
        );

        const calendarPath =
            `/calendar/v3/calendars/${encodeURIComponent(storedData.calendarId)}`;

        try {
            const calendar = await googleRequest(
                google,
                calendarPath
            );

            console.log(
                'EXISTING GOOGLE CALENDAR VERIFIED:',
                calendar.id
            );

            return {
                calendarId: calendar.id,
                storedData
            };

        } catch (error) {
            if (error.status !== 404) {
                throw error;
            }

            console.log(
                'STORED GOOGLE CALENDAR IS NOT ACCESSIBLE.'
            );

            console.log(
                'CREATING A REPLACEMENT GOOGLE CALENDAR.'
            );
        }
    }

    // STEP 2: CREATE A NEW GOOGLE CALENDAR

    console.log('CREATING NEW GOOGLE CALENDAR');

    const calendar = await googleRequest(
        google,
        '/calendar/v3/calendars',
        {
            method: 'POST',
            body: JSON.stringify({
                summary: CALENDAR_NAME,
                timeZone: CALENDAR_TIME_ZONE
            })
        }
    );

    if (!calendar.id) {
        throw new Error(
            'Google did not return a calendar ID.'
        );
    }

    // STEP 3: SAVE NEW CALENDAR ID

    storedData = {
        calendarId: calendar.id,
        eventIdsByIssue: {},
        lastSync: null,
        googleEmail: null
    };

    await kvs.set(storageKey, storedData);

    console.log(
        'NEW GOOGLE CALENDAR CREATED:',
        calendar.id
    );

    return {
        calendarId: calendar.id,
        storedData
    };
}

// =====================================================
// GOOGLE EVENT ID
// =====================================================

function generateGoogleEventId(issueKey) {
    return createHash('sha256')
        .update(issueKey)
        .digest('hex');
}

// =====================================================
// CREATE OR UPDATE GOOGLE EVENT
// =====================================================

async function upsertGoogleEvent(
    google,
    calendarId,
    issue
) {
    const eventId = generateGoogleEventId(issue.key);
    const event = buildGoogleEvent(issue);

    if (!event) {
        return {
            skipped: true,
            eventId
        };
    }

    const encodedCalendarId = encodeURIComponent(calendarId);
    const encodedEventId = encodeURIComponent(eventId);

    const eventPath =
        `/calendar/v3/calendars/${encodedCalendarId}` +
        `/events/${encodedEventId}`;

    // STEP 1: CHECK IF EVENT EXISTS

    try {
        await googleRequest(google, eventPath);

        // STEP 2: UPDATE EXISTING EVENT

        await googleRequest(
            google,
            eventPath,
            {
                method: 'PATCH',
                body: JSON.stringify(event)
            }
        );

        console.log('GOOGLE EVENT UPDATED:', issue.key);

        return {
            created: false,
            updated: true,
            eventId
        };

    } catch (error) {
        if (error.status !== 404) {
            throw error;
        }

        console.log(
            'GOOGLE EVENT NOT FOUND; ATTEMPTING CREATION:',
            issue.key
        );
    }

    // STEP 3: CREATE NEW EVENT

    const createPath =
        `/calendar/v3/calendars/${encodedCalendarId}/events`;

    const createdEvent = await googleRequest(
        google,
        createPath,
        {
            method: 'POST',
            body: JSON.stringify({
                ...event,
                id: eventId
            })
        }
    );

    console.log('GOOGLE EVENT CREATED:', issue.key);

    return {
        created: true,
        updated: false,
        eventId: createdEvent.id || eventId
    };
}

// =====================================================
// DELETE OBSOLETE GOOGLE EVENTS
// =====================================================

async function deleteGoogleEvent(
    google,
    calendarId,
    eventId
) {
    const path =
        `/calendar/v3/calendars/${encodeURIComponent(calendarId)}` +
        `/events/${encodeURIComponent(eventId)}`;

    try {
        await googleRequest(
            google,
            path,
            {
                method: 'DELETE'
            }
        );

        return true;

    } catch (error) {
        if (error.status === 404 || error.status === 410) {
            return false;
        }

        throw error;
    }
}

// =====================================================
// MICROSOFT OUTLOOK AUTHENTICATION AND API REQUESTS
// =====================================================

const REQUIRED_FOR_ACCESS = ['user.read', 'calendars.readwrite'];

async function getMicrosoftClient() {
    const microsoft = api.asUser().withProvider(
        MICROSOFT_PROVIDER,
        MICROSOFT_GRAPH_REMOTE
    );

    let account = null;
    try {
        account = await microsoft.getAccount();
    } catch (err) {
        console.log('MICROSOFT ACCOUNT NOT CONNECTED YET');
    }

    const granted = new Set(
        (account?.scopes || []).map(s => s.toLowerCase())
    );
    const hasRequiredScopes = REQUIRED_FOR_ACCESS.every(s => granted.has(s));

    if (!hasRequiredScopes) {
        console.log(
            'MICROSOFT CALENDAR PERMISSION REQUIRED; REQUESTING CONSENT'
        );
        await microsoft.requestCredentials([
            ...new Set([...(account?.scopes || []), ...MICROSOFT_SCOPES])
        ]);
    }

    return microsoft;
}


async function microsoftRequest(microsoft, path, options = {}) {
    const method = options.method || 'GET';
    const response = await microsoft.fetch(path, {
        ...options,
        headers: {
            'Content-Type': 'application/json',
            ...(options.headers || {})
        }
    });

    const responseText = await response.text();
    let data = {};

    if (responseText) {
        try {
            data = JSON.parse(responseText);
        } catch {
            data = { message: responseText };
        }
    }

    if (!response.ok) {
        const message =
            data.error?.message ||
            data.message ||
            responseText ||
            response.statusText;

        console.error('MICROSOFT GRAPH REQUEST FAILED:', {
            method,
            path,
            status: response.status,
            response: data
        });

        const error = new Error(
            `Microsoft Graph error ${response.status}: ${message}`
        );

        error.status = response.status;
        error.microsoftResponse = data;
        error.method = method;
        error.path = path;

        throw error;
    }

    return data;
}

// =====================================================
// CREATE OR RETRIEVE OUTLOOK CALENDAR
// =====================================================

async function getOrCreateOutlookCalendar(microsoft, accountId) {
    const storageKey = `space-calendar:microsoft:${accountId}`;
    let storedData = await kvs.get(storageKey);

    if (storedData?.calendarId) {
        const calendarPath =
            `/v1.0/me/calendars/` +
            encodeURIComponent(storedData.calendarId);

        try {
            const calendar = await microsoftRequest(
                microsoft,
                calendarPath
            );

            return {
                calendarId: calendar.id,
                storedData
            };
        } catch (error) {
            if (error.status !== 404) {
                throw error;
            }

            console.log(
                'STORED OUTLOOK CALENDAR IS NOT ACCESSIBLE; CREATING A REPLACEMENT.'
            );
        }
    }

    const calendar = await microsoftRequest(
        microsoft,
        '/v1.0/me/calendars',
        {
            method: 'POST',
            body: JSON.stringify({
                name: CALENDAR_NAME
            })
        }
    );

    if (!calendar.id) {
        throw new Error(
            'Microsoft Graph did not return a calendar ID.'
        );
    }

    storedData = {
        calendarId: calendar.id,
        eventIdsByIssue: {},
        lastSync: null,
        microsoftEmail: null
    };

    await kvs.set(storageKey, storedData);

    return {
        calendarId: calendar.id,
        storedData
    };
}

// =====================================================
// BUILD AND SYNCHRONIZE OUTLOOK EVENTS
// =====================================================

function buildOutlookEvent(issue) {
    const startDate = issue.fields[START_DATE_FIELD];
    const dueDate = issue.fields[DUE_DATE_FIELD];

    if (
        !isValidDate(startDate) ||
        !isValidDate(dueDate) ||
        dueDate < startDate ||
        dueDate < getTodayDate()
    ) {
        return null;
    }

    const description = convertDescription(
        issue.fields.description
    );

    return {
        subject: `${issue.key}: ${issue.fields.summary || issue.key}`,
        body: {
            contentType: 'text',
            content:
                `Jira Issue: ${issue.key}\n` +
                `Start Date: ${startDate}\n` +
                `Due Date: ${dueDate}\n\n` +
                description
        },
        isAllDay: true,
        start: {
            dateTime: `${startDate}T00:00:00`,
            timeZone: OUTLOOK_TIME_ZONE
        },
        end: {
            dateTime: `${addOneDay(dueDate)}T00:00:00`,
            timeZone: OUTLOOK_TIME_ZONE
        }
    };
}

function generateOutlookTransactionId(accountId, issueKey) {
    return createHash('sha256')
        .update(`space-calendar:${accountId}:${issueKey}`)
        .digest('hex');
}

async function upsertOutlookEvent(
    microsoft,
    calendarId,
    accountId,
    issue,
    previousEventId
) {
    const event = buildOutlookEvent(issue);

    if (!event) {
        return {
            skipped: true
        };
    }

    const calendarPath =
        `/v1.0/me/calendars/${encodeURIComponent(calendarId)}/events`;

    if (previousEventId) {
        const eventPath =
            `${calendarPath}/${encodeURIComponent(previousEventId)}`;

        try {
            const updatedEvent = await microsoftRequest(
                microsoft,
                eventPath,
                {
                    method: 'PATCH',
                    body: JSON.stringify(event)
                }
            );

            return {
                created: false,
                updated: true,
                eventId: updatedEvent.id || previousEventId
            };
        } catch (error) {
            if (error.status !== 404) {
                throw error;
            }

            console.log(
                'STORED OUTLOOK EVENT NOT FOUND; RECREATING:',
                issue.key
            );
        }
    }

    const createdEvent = await microsoftRequest(
        microsoft,
        calendarPath,
        {
            method: 'POST',
            body: JSON.stringify({
                ...event,
                transactionId: generateOutlookTransactionId(
                    accountId,
                    issue.key
                )
            })
        }
    );

    if (!createdEvent.id) {
        throw new Error(
            `Microsoft Graph did not return an event ID for ${issue.key}.`
        );
    }

    return {
        created: true,
        updated: false,
        eventId: createdEvent.id
    };
}

async function deleteOutlookEvent(
    microsoft,
    calendarId,
    eventId
) {
    const path =
        `/v1.0/me/calendars/${encodeURIComponent(calendarId)}` +
        `/events/${encodeURIComponent(eventId)}`;

    try {
        await microsoftRequest(
            microsoft,
            path,
            {
                method: 'DELETE'
            }
        );

        return true;
    } catch (error) {
        if (error.status === 404 || error.status === 410) {
            return false;
        }

        throw error;
    }
}

// =====================================================
// RESOLVER: GET CALENDAR EVENTS
// =====================================================

resolver.define('getCalendarEvents', async ({ payload }) => {
    console.log('=== GET CALENDAR EVENTS ===');

    const startDate = payload?.start || payload?.startDate;
    const endDate = payload?.end || payload?.endDate;

    if (
        !isValidDate(startDate) ||
        !isValidDate(endDate) ||
        endDate <= startDate
    ) {
        throw new Error('Invalid calendar date range.');
    }

    const user = await getCurrentJiraUser();

    console.log('CALENDAR USER:', user.displayName);

    const lastVisibleDate = new Date(
        `${endDate}T00:00:00.000Z`
    );

    lastVisibleDate.setUTCDate(
        lastVisibleDate.getUTCDate() - 1
    );

    const jqlEndDate = lastVisibleDate
        .toISOString()
        .slice(0, 10);

    const jql =
        `assignee = "${user.accountId}" ` +
        `AND cf[10015] <= "${jqlEndDate}" ` +
        `AND duedate >= "${startDate}" ` +
        'ORDER BY cf[10015] ASC';

    const fields = [
        'summary',
        'description',
        START_DATE_FIELD,
        DUE_DATE_FIELD,
        'assignee'
    ].join(',');

    const allIssues = [];
    let nextPageToken = null;

    do {
        const response = nextPageToken
            ? await api.asUser().requestJira(
                route`/rest/api/3/search/jql?jql=${jql}&fields=${fields}&maxResults=100&nextPageToken=${nextPageToken}`
            )
            : await api.asUser().requestJira(
                route`/rest/api/3/search/jql?jql=${jql}&fields=${fields}&maxResults=100`
            );

        if (!response.ok) {
            throw new Error(
                `Jira search failed: ${await response.text()}`
            );
        }

        const page = await response.json();

        allIssues.push(...(page.issues || []));
        nextPageToken = page.nextPageToken || null;

    } while (nextPageToken);

    return allIssues
        .filter(issue =>
            issue.fields.assignee?.accountId === user.accountId
        )
        .map(issue => {
            const start = issue.fields[START_DATE_FIELD];
            const due = issue.fields[DUE_DATE_FIELD];

            if (
                !isValidDate(start) ||
                !isValidDate(due) ||
                due < start ||
                due < getTodayDate()
            ) {
                return null;
            }

            return {
                id: issue.key,
                title: `${issue.key}: ${issue.fields.summary || issue.key}`,
                start,
                end: addOneDay(due),
                allDay: true,
                extendedProps: {
                    issueKey: issue.key,
                    description: convertDescription(
                        issue.fields.description
                    ),
                    startDate: start,
                    dueDate: due
                }
            };
        })
        .filter(Boolean);
});

// =====================================================
// RESOLVER: TEST GOOGLE CONNECTION
// =====================================================

resolver.define('testGoogleConnection', async () => {
    const google = await getGoogleClient();

    const profile = await googleRequest(
        google,
        '/userinfo/v2/me'
    );

    return {
        connected: true,
        message: 'Google account connected successfully!',
        email: profile.email
    };
});

// =====================================================
// RESOLVER: TEST BACKEND AUTHENTICATION
// =====================================================

resolver.define('testBackendAuthentication', async ({ context }) => {
    console.log('=== TESTING BACKEND AUTHENTICATION ===');

    const result = await authenticateWithBackend(context);

    console.log('BACKEND AUTHENTICATION SUCCESSFUL');

    return result;
});

// =====================================================
// RESOLVER: SYNC GOOGLE CALENDAR
// =====================================================

resolver.define('syncGoogleCalendar', async () => {
    console.log('=== GOOGLE CALENDAR SYNC STARTED ===');

    const user = await getCurrentJiraUser();

    console.log('SYNCING JIRA USER:', user.displayName);
    console.log('SYNCING ACCOUNT ID:', user.accountId);

    const google = await getGoogleClient();

    const profile = await googleRequest(
        google,
        '/userinfo/v2/me'
    );

    console.log('CONNECTED GOOGLE ACCOUNT:', profile.email);

    const {
        calendarId,
        storedData
    } = await getOrCreateGoogleCalendar(
        google,
        user.accountId
    );

    const issues = await getAllAssignedIssues(
        user.accountId
    );

    const today = getTodayDate();

    const eligibleIssues = issues.filter(issue => {
        const start = issue.fields[START_DATE_FIELD];
        const due = issue.fields[DUE_DATE_FIELD];

        return (
            isValidDate(start) &&
            isValidDate(due) &&
            due >= start &&
            due >= today
        );
    });

    console.log('ELIGIBLE ISSUES:', eligibleIssues.length);

    const newEventIds = {};

    let created = 0;
    let updated = 0;
    let skipped = 0;

    for (const issue of eligibleIssues) {
        console.log('PROCESSING JIRA ISSUE:', issue.key);

        const result = await upsertGoogleEvent(
            google,
            calendarId,
            issue
        );

        if (result.skipped) {
            skipped++;
            continue;
        }

        newEventIds[issue.key] = result.eventId;

        if (result.created) {
            created++;
        } else if (result.updated) {
            updated++;
        }
    }

    const previousEventIds = storedData?.eventIdsByIssue || {};

    let deleted = 0;

    for (const [issueKey, eventId] of Object.entries(previousEventIds)) {
        if (!newEventIds[issueKey]) {
            const wasDeleted = await deleteGoogleEvent(
                google,
                calendarId,
                eventId
            );

            if (wasDeleted) {
                deleted++;
            }

            console.log('OBSOLETE EVENT PROCESSED:', issueKey);
        }
    }

    const storageKey =
        `space-calendar:google:${user.accountId}`;

    await kvs.set(storageKey, {
        calendarId,
        eventIdsByIssue: newEventIds,
        lastSync: new Date().toISOString(),
        googleEmail: profile.email
    });

    console.log('=== GOOGLE CALENDAR SYNC COMPLETED ===');

    return {
        success: true,
        message: 'Google Calendar synchronized successfully!',
        jiraUser: user.displayName,
        googleEmail: profile.email,
        calendarId,
        totalIssues: eligibleIssues.length,
        created,
        updated,
        deleted,
        skipped,
        lastSync: new Date().toISOString(),
        calendarUrl: 'https://calendar.google.com/calendar/u/0/r'
    };
});

// =====================================================
// RESOLVERS: TEST AND SYNC MICROSOFT OUTLOOK
// =====================================================

resolver.define('testMicrosoftConnection', async () => {
    const microsoft = await getMicrosoftClient();
    const profile = await microsoftRequest(
        microsoft,
        '/v1.0/me?$select=id,displayName,mail,userPrincipalName'
    );

    return {
        connected: true,
        message: 'Microsoft Outlook account connected successfully!',
        email: profile.mail || profile.userPrincipalName
    };
});

resolver.define('syncOutlookCalendar', async () => {
    console.log('=== OUTLOOK CALENDAR SYNC STARTED ===');

    const user = await getCurrentJiraUser();
    const microsoft = await getMicrosoftClient();
    const profile = await microsoftRequest(
        microsoft,
        '/v1.0/me?$select=id,displayName,mail,userPrincipalName'
    );
    const microsoftEmail =
        profile.mail || profile.userPrincipalName;

    const {
        calendarId,
        storedData
    } = await getOrCreateOutlookCalendar(
        microsoft,
        user.accountId
    );

    const issues = await getAllAssignedIssues(
        user.accountId
    );
    const today = getTodayDate();
    const eligibleIssues = issues.filter(issue => {
        const start = issue.fields[START_DATE_FIELD];
        const due = issue.fields[DUE_DATE_FIELD];

        return (
            isValidDate(start) &&
            isValidDate(due) &&
            due >= start &&
            due >= today
        );
    });

    const newEventIds = {};
    let created = 0;
    let updated = 0;
    let skipped = 0;

    for (const issue of eligibleIssues) {
        const result = await upsertOutlookEvent(
            microsoft,
            calendarId,
            user.accountId,
            issue,
            storedData?.eventIdsByIssue?.[issue.key]
        );

        if (result.skipped) {
            skipped++;
            continue;
        }

        newEventIds[issue.key] = result.eventId;

        if (result.created) {
            created++;
        } else if (result.updated) {
            updated++;
        }
    }

    const previousEventIds =
        storedData?.eventIdsByIssue || {};
    let deleted = 0;

    for (const [issueKey, eventId] of Object.entries(previousEventIds)) {
        if (!newEventIds[issueKey]) {
            const wasDeleted = await deleteOutlookEvent(
                microsoft,
                calendarId,
                eventId
            );

            if (wasDeleted) {
                deleted++;
            }
        }
    }

    const lastSync = new Date().toISOString();
    await kvs.set(
        `space-calendar:microsoft:${user.accountId}`,
        {
            calendarId,
            eventIdsByIssue: newEventIds,
            lastSync,
            microsoftEmail
        }
    );

    console.log('=== OUTLOOK CALENDAR SYNC COMPLETED ===');

    return {
        success: true,
        message: 'Outlook Calendar synchronized successfully!',
        jiraUser: user.displayName,
        microsoftEmail,
        calendarId,
        totalIssues: eligibleIssues.length,
        created,
        updated,
        deleted,
        skipped,
        lastSync
    };
});

// =====================================================
// EXPORT RESOLVER
// =====================================================

export const handler = resolver.getDefinitions();
