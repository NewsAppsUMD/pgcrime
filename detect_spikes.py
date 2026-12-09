#!/usr/bin/env python3
"""
Flag unusual recent increases in each offense category.

Each daily report lists the last seven days of counts. This script stitches
the archive into one daily series per offense (when reports disagree about a
day, the most recent report wins, because counts are revised upward as late
reports arrive), then asks, for two windows:

  * 7 days:  the last 7 days vs. the average week in the 8 weeks before them
  * 28 days: the last 28 days vs. the average 28 days in the 16 weeks before

how likely a count at least this high would be if nothing had changed.
Below 1% is a "spike"; below 5% is "elevated" (worth watching).

Notes on the method:

  * Categories whose counts swing more than pure chance (most property
    crimes) get a negative binomial test, which allows for that extra
    variation. Categories that behave like chance (domestic violence and most
    violent crimes) get a Poisson test. The amount of extra variation is
    measured from each category's own history.
  * Categories that average under ~2 incidents a week (murder, DV shootings,
    carjacking...) are not tested: one incident would count as a spike. Their
    raw counts are reported instead.
  * The newest days are undercounted until later reports fill them in, so a
    spike in the latest window is, if anything, understated. Every result is
    marked provisional for that reason.
  * Windows that include a holiday are marked, since some offenses
    (especially domestic violence) cluster around holidays and weekends.

Output: data/json/alerts.json, used by the dashboard and by people reading
the repo. Run with --as-of YYYY-MM-DD to see what the script would have said
on an earlier date, using only the reports available then.
"""

import argparse
import json
import math
import re
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

DATA_DIR = Path(__file__).parent / 'data' / 'json'
DERIVED_FILES = ('manifest.json', 'timeseries.json', 'alerts.json')
DAY_KEY = re.compile(r'^\d{4}-\d{2}-\d{2}$')

# (window length in days, baseline length in days)
WINDOWS = ((7, 56), (28, 112))

SPIKE_P = 0.01
ELEVATED_P = 0.05
# A category is tested only if it averages at least this many incidents a day.
MIN_DAILY_RATE = 0.3
# And a window is only flagged if it is at least this many incidents above
# what was expected, so tiny counts can't trigger an alert on their own.
MIN_EXCESS = 3

# Parent of each sub-category, as laid out in the county's report. Alerts for a
# sub-category that make up most of its parent (DV Assault (No Weapon) is ~88%
# of Domestic Violence) usually fire together; `parent` lets readers and the
# dashboard group them instead of counting one event twice.
PARENTS = {
    'Rape': 'Sex Offense',
    'Fondling': 'Sex Offense',
    'Commercial Robbery': 'Robbery',
    'Residential Robbery': 'Robbery',
    'Citizen Robbery': 'Robbery',
    'Non-Fatal Shooting': 'Assault',
    'Assault (Other Weapon)': 'Assault',
    'Assault (No Weapon)': 'Assault',
    'DV Non-Fatal Shooting': 'Domestic Violence',
    'DV Assault (Other Weapon)': 'Domestic Violence',
    'DV Assault (No Weapon)': 'Domestic Violence',
    'Commercial Burglary': 'Burglary',
    'Residential Burglary': 'Burglary',
    'Other Burglary': 'Burglary',
    'Theft from Auto': 'Larceny',
    'Other Theft': 'Larceny',
}
SKIP_ROWS = {'DCR Offense - NON-VIOLENT'}  # a header row the parser picks up


# --------------------------------------------------------------------------
# Loading
# --------------------------------------------------------------------------

def load_daily_counts(as_of=None):
    """Return ({offense: {iso_date: count}}, {offense: latest stat row}, last report date)."""
    daily = {}
    latest_rows = {}
    last_report = None

    reports = []
    for path in DATA_DIR.glob('*.json'):
        if path.name in DERIVED_FILES:
            continue
        try:
            report = json.loads(path.read_text())
        except (json.JSONDecodeError, OSError) as e:
            print(f"Skipping {path.name}: {e}")
            continue
        report_date = report.get('report_date')
        if not report_date or (as_of and report_date > as_of):
            continue
        reports.append((report_date, report))

    # Oldest first, so later reports overwrite earlier ones.
    for report_date, report in sorted(reports, key=lambda r: r[0]):
        last_report = report_date
        seen = set()
        for stat in report.get('crime_statistics', []):
            name = stat.get('offense_type')
            if not name or name in SKIP_ROWS or name in seen:
                continue
            seen.add(name)
            latest_rows[name] = stat
            series = daily.setdefault(name, {})
            for key, value in stat.items():
                if DAY_KEY.match(key) and isinstance(value, int) and not isinstance(value, bool):
                    if as_of and key > as_of:
                        continue
                    series[key] = value

    return daily, latest_rows, last_report


# --------------------------------------------------------------------------
# Statistics
# --------------------------------------------------------------------------

def upper_tail(k, mu, phi):
    """P(X >= k) for a count with mean mu and variance phi * mu.

    phi == 1 is a Poisson count; phi > 1 is a negative binomial with the same
    mean and extra variation. Computed in log space so large counts don't
    underflow.
    """
    if k <= 0:
        return 1.0
    if mu <= 0:
        return 0.0
    if phi <= 1.0001:
        def log_pmf(i):
            return i * math.log(mu) - mu - math.lgamma(i + 1)
    else:
        r = mu / (phi - 1)       # size
        p = 1 / phi              # success probability
        def log_pmf(i):
            return (math.lgamma(i + r) - math.lgamma(r) - math.lgamma(i + 1)
                    + r * math.log(p) + i * math.log1p(-p))

    # Sum the tail directly from k upward until the terms stop mattering.
    total = 0.0
    sd = math.sqrt(phi * mu)
    upper = int(max(k, mu) + 40 * sd + 50)
    peak = None
    for i in range(k, upper):
        term = math.exp(log_pmf(i))
        total += term
        if peak is None or term > peak:
            peak = term
        elif term < peak * 1e-12:
            break
    return min(1.0, total)


def window_sums(series, days, end_idx, length):
    """Sum of `length` days ending at days[end_idx] (inclusive), or None if any day is missing."""
    start = end_idx - length + 1
    if start < 0:
        return None
    values = [series.get(d) for d in days[start:end_idx + 1]]
    if any(v is None for v in values):
        return None
    return sum(values)


def expected_count(series, days, end_idx, window, baseline):
    """Expected window total from the `baseline` days just before the window."""
    base_total = window_sums(series, days, end_idx - window, baseline)
    if base_total is None:
        return None
    return base_total / baseline * window


def estimate_dispersion(series, days, end_idx, window, baseline):
    """How much more the window totals vary than chance would (1.0 = chance).

    Measured over the category's history before the current window, by
    comparing each past window (stepping a week at a time) with its own
    baseline, the same comparison the test makes. Clamped at 1. Returns
    None when there are fewer than six past windows to measure from.
    """
    ratios = []
    idx = end_idx - window
    while idx - window - baseline + 1 >= 0:
        observed = window_sums(series, days, idx, window)
        mu = expected_count(series, days, idx, window, baseline)
        if observed is not None and mu and mu > 0:
            ratios.append((observed - mu) ** 2 / mu)
        idx -= 7
    if len(ratios) < 6:
        return None
    return max(1.0, sum(ratios) / len(ratios))


# --------------------------------------------------------------------------
# Holidays
# --------------------------------------------------------------------------

def _nth_weekday(year, month, weekday, n):
    """n-th given weekday (Mon=0) of a month; n=-1 for the last one."""
    if n > 0:
        d = date(year, month, 1)
        d += timedelta(days=(weekday - d.weekday()) % 7)
        return d + timedelta(weeks=n - 1)
    d = date(year + (month == 12), month % 12 + 1, 1) - timedelta(days=1)
    return d - timedelta(days=(d.weekday() - weekday) % 7)


def holidays(year):
    return {
        date(year, 1, 1): "New Year's Day",
        _nth_weekday(year, 1, 0, 3): 'Martin Luther King Jr. Day',
        _nth_weekday(year, 2, 0, 3): "Presidents' Day",
        _nth_weekday(year, 5, 0, -1): 'Memorial Day',
        date(year, 6, 19): 'Juneteenth',
        date(year, 7, 4): 'Independence Day',
        _nth_weekday(year, 9, 0, 1): 'Labor Day',
        _nth_weekday(year, 10, 0, 2): 'Columbus / Indigenous Peoples\' Day',
        date(year, 10, 31): 'Halloween',
        date(year, 11, 11): 'Veterans Day',
        _nth_weekday(year, 11, 3, 4): 'Thanksgiving',
        date(year, 12, 24): 'Christmas Eve',
        date(year, 12, 25): 'Christmas Day',
        date(year, 12, 31): "New Year's Eve",
    }


def holidays_between(start, end):
    found = []
    for year in range(start.year, end.year + 1):
        for day, name in holidays(year).items():
            if start <= day <= end:
                found.append({'date': day.isoformat(), 'name': name})
    return sorted(found, key=lambda h: h['date'])


# --------------------------------------------------------------------------
# Main
# --------------------------------------------------------------------------

def describe(name, window, observed, expected, level):
    pct = (observed - expected) / expected * 100 if expected else None
    pct_text = f", {pct:+.0f}%" if pct is not None else ''
    label = {'spike': 'Spike', 'elevated': 'Elevated'}[level]
    span = 'week' if window == 7 else '28 days'
    return (f"{label}: {name}: {observed} in the last {span} vs. about "
            f"{expected:.0f} expected{pct_text}")


def detect(as_of=None):
    daily, latest_rows, last_report = load_daily_counts(as_of)
    if not daily:
        raise SystemExit('No reports found.')

    all_days = sorted(set().union(*(s.keys() for s in daily.values())))
    end_day = all_days[-1]
    first = date.fromisoformat(all_days[0])
    last = date.fromisoformat(end_day)
    days = [(first + timedelta(days=i)).isoformat() for i in range((last - first).days + 1)]
    end_idx = len(days) - 1

    categories = []
    alerts = []

    for name, series in daily.items():
        row = latest_rows.get(name, {})
        entry = {
            'offense_type': name,
            'parent': PARENTS.get(name),
            'ytd_2026': row.get('ytd_2026'),
            'ytd_2025': row.get('ytd_2025'),
        }

        # Average daily rate over the longest window plus its baseline, or over
        # as much of that as the archive covers (at least four weeks).
        long_window, long_base = WINDOWS[-1]
        span_days = min(long_window + long_base, end_idx + 1)
        recent_rate = None
        if span_days >= 28:
            span = window_sums(series, days, end_idx, span_days)
            if span is not None:
                recent_rate = span / span_days
        entry['daily_rate'] = round(recent_rate, 2) if recent_rate is not None else None

        if recent_rate is None or recent_rate < MIN_DAILY_RATE:
            # Too rare to test: report raw counts.
            entry['method'] = 'counts only (too rare to test)'
            entry['windows'] = [
                {'days': w, 'end': end_day,
                 'start': days[end_idx - w + 1] if end_idx - w + 1 >= 0 else None,
                 'observed': window_sums(series, days, end_idx, w)}
                for w, _ in WINDOWS
            ]
            categories.append(entry)
            continue

        entry['windows'] = []
        phi_fallback = 1.0
        for window, baseline in WINDOWS:
            observed = window_sums(series, days, end_idx, window)
            expected = expected_count(series, days, end_idx, window, baseline)
            start_day = days[end_idx - window + 1]
            result = {
                'days': window,
                'start': start_day,
                'end': end_day,
                'baseline_start': days[end_idx - window - baseline + 1]
                    if end_idx - window - baseline + 1 >= 0 else None,
                'baseline_end': days[end_idx - window]
                    if end_idx - window >= 0 else None,
                'observed': observed,
                'expected': round(expected, 1) if expected is not None else None,
                'level': None,
            }
            if observed is None or expected is None:
                result['note'] = 'not enough history'
                entry['windows'].append(result)
                continue

            # Windows are ordered shortest first. If there isn't enough history
            # to measure a longer window's variation, borrow the shorter one's.
            phi = estimate_dispersion(series, days, end_idx, window, baseline)
            if phi is None:
                phi = phi_fallback
            phi_fallback = max(phi_fallback, phi)
            p = upper_tail(observed, expected, phi)
            result.update({
                'percent_change': round((observed - expected) / expected * 100, 1) if expected else None,
                'dispersion': round(phi, 2),
                'test': 'poisson' if phi <= 1.0001 else 'negative binomial',
                'p_value': round(p, 5),
                'holidays': holidays_between(date.fromisoformat(start_day), last),
            })

            if observed - expected >= MIN_EXCESS:
                if p < SPIKE_P:
                    result['level'] = 'spike'
                elif p < ELEVATED_P:
                    result['level'] = 'elevated'

            if result['level']:
                alerts.append({
                    'offense_type': name,
                    'parent': PARENTS.get(name),
                    'level': result['level'],
                    'window_days': window,
                    'start': start_day,
                    'end': end_day,
                    'observed': observed,
                    'expected': result['expected'],
                    'percent_change': result['percent_change'],
                    'p_value': result['p_value'],
                    'holidays': result['holidays'],
                    'summary': describe(name, window, observed, expected, result['level']),
                })
            entry['windows'].append(result)

        entry['method'] = 'tested'
        categories.append(entry)

    alerts.sort(key=lambda a: (a['level'] != 'spike', a['p_value']))

    return {
        'generated_at': datetime.now(timezone.utc).isoformat(),
        'as_of': end_day,
        'last_report': last_report,
        'provisional': True,
        'method': {
            'windows': [{'days': w, 'baseline_days': b} for w, b in WINDOWS],
            'spike_p': SPIKE_P,
            'elevated_p': ELEVATED_P,
            'min_daily_rate': MIN_DAILY_RATE,
            'min_excess': MIN_EXCESS,
            'notes': [
                'Counts for the most recent days usually rise as later reports '
                'fill them in, so recent windows are understated.',
                'A flag means a count this high would be unlikely if nothing '
                'had changed. It is a reason to ask questions, not a finding.',
                'Sub-categories carry a parent; alerts for a parent and a '
                'sub-category that makes up most of it usually reflect the same '
                'incidents.',
            ],
        },
        'alerts': alerts,
        'categories': categories,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--as-of', help='Only use reports up to this date (YYYY-MM-DD).')
    parser.add_argument('--no-write', action='store_true', help="Print results without writing alerts.json.")
    args = parser.parse_args()

    result = detect(args.as_of)

    if not args.no_write:
        out_path = DATA_DIR / 'alerts.json'
        with open(out_path, 'w') as f:
            json.dump(result, f, indent=2)
        print(f"✓ Wrote {out_path}")

    print(f"  As of {result['as_of']} (provisional: recent days are still filling in)")
    if not result['alerts']:
        print('  No spikes or elevated categories.')
    for alert in result['alerts']:
        holiday = ''
        if alert['holidays']:
            holiday = ' [includes ' + ', '.join(h['name'] for h in alert['holidays']) + ']'
        parent = f" (part of {alert['parent']})" if alert['parent'] else ''
        print(f"  {alert['summary']}{parent}, p={alert['p_value']:.4f}{holiday}")


if __name__ == '__main__':
    main()
