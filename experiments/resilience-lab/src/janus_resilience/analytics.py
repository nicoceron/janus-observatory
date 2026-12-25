"""Exact analytic expectations for the published collapse-recovery dynamics.

The model is piecewise-linear between discrete events, so ensemble expectations follow
discrete renewal recursions on the integer-year grid. Given fixed parameters these
recursions are EXACT - no Monte Carlo noise - for

  - expected duty cycle,
  - expected number of collapses,
  - probability of never collapsing within the window,
  - the full time-to-first-collapse distribution and its paper-style truncated mean.

Roles in this experiment:

  1. analytic baseline that learned surrogates must match or beat,
  2. validation target for both simulators via distributional checks,
  3. deterministic surrogate used inside global sensitivity analysis.

Step semantics mirror the reference simulator and ADR-0001: a step is active iff the
system is outside recovery delay; growth and depletion apply during active steps; a
collapse ends the current step; recovery delay then runs rd inactive steps; resources
are restored to rf * R0 afterwards; the hazard Bernoulli applies during active steps.

Only timing parameters (R0, delta, h, rd, rf) enter these metrics. The growth rate r and
collapse fraction cf shape technology levels but cannot affect activity timing, which is
the structural reason the paper reports cf as a negligible lever for every outcome
metric reproduced here.

Implementation notes. There are exactly two distinct active spans: the fresh span with
stock R0 and the recovered span with stock rf * R0; both continue into the same
post-collapse state. Writing B[u] for the continuation value u years after a collapse,
each span obeys

    A[u] = sum_k w(k) * B[u-k] + deterministic(u) + tail(u),

with w(k) the span-ending probabilities. The geometric part of that sum satisfies a
first-order sliding recurrence, so one ascending pass fills every table in O(window).
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class AnalyticMetrics:
    expected_duty_cycle: float
    expected_collapses: float
    prob_never_collapsed: float
    paper_style_mean_first_collapse: float


@dataclass(frozen=True)
class RenewalTables:
    """Renewal recursions indexed by remaining window u = 0..window."""

    active_from_fresh_span: np.ndarray
    active_after_collapse: np.ndarray
    collapses_from_fresh_span: np.ndarray
    first_collapse_pmf: np.ndarray
    prob_never_collapsed: float


def depletion_horizon(stock: float, delta: float) -> int | None:
    """Active steps until R <= 0 for a span starting with `stock`; None if never."""
    if delta <= 0 or stock <= 0:
        return None
    return int(math.ceil(stock / delta))


def _series_sums(h: float, q: float, window: int) -> tuple[np.ndarray, np.ndarray]:
    """G[j] = sum_{k<=j} k q^(k-1) h and H[j] = sum_{k<=j} q^(k-1) h."""
    ks = np.arange(1, window + 1, dtype=float)
    g = np.concatenate(([0.0], np.cumsum(ks * q ** np.arange(0, window) * h)))
    hh = np.concatenate(([0.0], np.cumsum(q ** np.arange(0, window) * h)))
    return g, hh


def _first_collapse(
    h: float, qpow: np.ndarray, horizon: int | None, window: int
) -> tuple[np.ndarray, float]:
    """PMF of the first collapse year on 0..window, and P(no collapse in the window)."""
    pmf = np.zeros(window + 1)
    first_len = window if horizon is None else min(horizon, window)
    pmf[1 : first_len + 1] = qpow[:first_len] * h
    if horizon is not None and horizon <= window:
        pmf[horizon] = qpow[horizon - 1]
    never = float(qpow[window]) if (horizon is None or horizon > window) else 0.0
    return pmf, never


def _truncated_mean(pmf: np.ndarray, never: float, window: int) -> float:
    """Paper-style mean first-collapse year: runs that never collapse count as `window`."""
    mean = float(np.dot(pmf[1:], np.arange(1, window + 1, dtype=float)))
    return mean + never * window if never > 0.0 else mean


def renewal_tables(
    r0: float,
    delta: float,
    h: float,
    rd: int,
    rf: float,
    window: int,
) -> RenewalTables:
    q = 1.0 - h
    qpow = q ** np.arange(window + 1)
    g_sum, h_sum = _series_sums(h, q, window)

    horizons: dict[str, int | None] = {
        "fresh": depletion_horizon(r0, delta),
        "post": depletion_horizon(rf * r0, delta),
    }
    post_alive = rf * r0 > 0

    a = {"fresh": np.zeros(window + 1), "post": np.zeros(window + 1)}
    c = {"fresh": np.zeros(window + 1), "post": np.zeros(window + 1)}
    b_cont = np.zeros(window + 1)
    cb_cont = np.zeros(window + 1)

    slide_a = {"fresh": 0.0, "post": 0.0}
    slide_c = {"fresh": 0.0, "post": 0.0}

    for u in range(1, window + 1):
        b_prev = b_cont[u - 1]
        cb_prev = cb_cont[u - 1]
        kinds = ("post", "fresh") if post_alive else ("fresh",)
        for kind in kinds:
            slide_a[kind] = b_prev + q * slide_a[kind]
            slide_c[kind] = cb_prev + q * slide_c[kind]
            m = horizons[kind]
            if m is not None and u - 1 >= m:
                slide_a[kind] -= qpow[m] * b_cont[u - 1 - m]
                slide_c[kind] -= qpow[m] * cb_cont[u - 1 - m]
            if m is None or u < m:
                a[kind][u] = h * slide_a[kind] + g_sum[u] + qpow[u] * u
                c[kind][u] = h * slide_c[kind] + h_sum[u]
            else:
                end_weight = qpow[m - 1]
                a[kind][u] = (
                    h * slide_a[kind]
                    + (1.0 - h) * end_weight * b_cont[u - m]
                    + g_sum[m]
                    + m * end_weight * (1.0 - h)
                )
                c[kind][u] = h * slide_c[kind] + (1.0 - h) * end_weight * cb_cont[u - m] + 1.0

        rest = u - rd
        if post_alive and rest > 0:
            b_cont[u] = a["post"][rest]
            cb_cont[u] = c["post"][rest]

    pmf, never = _first_collapse(h, qpow, horizons["fresh"], window)
    return RenewalTables(
        active_from_fresh_span=a["fresh"],
        active_after_collapse=b_cont,
        collapses_from_fresh_span=c["fresh"],
        first_collapse_pmf=pmf,
        prob_never_collapsed=never,
    )


def first_collapse_distribution(
    r0: float,
    delta: float,
    h: float,
    window: int,
) -> tuple[np.ndarray, float]:
    """PMF of first-collapse time on indices 1..window plus P(no collapse ever).

    The first collapse can only occur during the first active span, so the never-
    collapsed probability equals the probability that the first span outlives the
    window: (1-h)^window when the depletion horizon exceeds the window, else 0.
    """
    tables = renewal_tables(r0, delta, h, rd=0, rf=0.0, window=window)
    return tables.first_collapse_pmf, tables.prob_never_collapsed


def expected_metrics(
    r0: float,
    delta: float,
    h: float,
    rd: int,
    rf: float,
    window: int = 1000,
) -> AnalyticMetrics:
    tables = renewal_tables(r0, delta, h, rd, rf, window)
    return AnalyticMetrics(
        expected_duty_cycle=float(tables.active_from_fresh_span[window]) / window,
        expected_collapses=float(tables.collapses_from_fresh_span[window]),
        prob_never_collapsed=tables.prob_never_collapsed,
        paper_style_mean_first_collapse=_truncated_mean(
            tables.first_collapse_pmf, tables.prob_never_collapsed, window
        ),
    )


# Parameter sets advanced together: enough to spread the cost of each yearly step, few enough
# that the two tables stay near 30 MB.
_BATCH = 2048


def _span_totals(
    h: float, fresh: np.ndarray, post: np.ndarray, rd: np.ndarray, window: int
) -> tuple[np.ndarray, np.ndarray]:
    """Expected active years and collapses over the window, one column per parameter set.

    `fresh` and `post` are the depletion horizons of the two spans, with window + 1 standing
    for "outlives the window" and 0 for a post-collapse span that never starts (rf * R0 = 0).

    This is the recursion of `renewal_tables` with one array operation per scalar operation,
    in the same order, so each column rounds exactly like a separate scalar call. Row 0 of the
    tables is zero: reading it replaces the scalar branches for "too early to matter", since
    adding or subtracting an exact zero changes nothing.
    """
    n = rd.size
    q = 1.0 - h
    qpow = q ** np.arange(window + 1)
    g_sum, h_sum = _series_sums(h, q, window)

    alive = post > 0
    horizon = np.stack((np.where(alive, post, window + 1), fresh))
    at_end = np.minimum(horizon, window)
    end_weight = qpow[at_end - 1]
    ending = (1.0 - h) * end_weight
    leaving = qpow[at_end]
    g_end = g_sum[at_end]
    tail_end = horizon * end_weight * (1.0 - h)

    # After a collapse the continuation B[v] equals A_post[v - rd], so one table serves both.
    active = np.zeros((window + 1, n))
    collapses = np.zeros((window + 1, n))
    columns = np.arange(n)
    slide_a = np.zeros((2, n))
    slide_c = np.zeros((2, n))
    ended_a = np.zeros((2, n))
    ended_c = np.zeros((2, n))

    for u in range(1, window + 1):
        previous = np.maximum(u - 1 - rd, 0)
        slide_a = active[previous, columns] + q * slide_a - leaving * ended_a
        slide_c = collapses[previous, columns] + q * slide_c - leaving * ended_c
        row = np.maximum(u - horizon - rd, 0)
        ended_a = active[row, columns]
        ended_c = collapses[row, columns]
        running = u < horizon
        total_a = (
            h * slide_a
            + ending * ended_a
            + np.where(running, g_sum[u], g_end)
            + np.where(running, qpow[u] * u, tail_end)
        )
        total_c = h * slide_c + ending * ended_c + np.where(running, h_sum[u], 1.0)
        active[u] = np.where(alive, total_a[0], 0.0)
        collapses[u] = np.where(alive, total_c[0], 0.0)

    return total_a[1], total_c[1]


def expected_metrics_by_draw(
    draws: dict[str, np.ndarray],
    window: int = 1000,
) -> dict[str, np.ndarray]:
    """`expected_metrics` for every draw of an ensemble, to the last bit.

    The recursion sees a draw only through its hazard, its two depletion horizons, and its
    recovery delay, so draws are grouped by hazard and advanced together.
    """
    r0, delta, rf = (np.asarray(draws[name], dtype=float) for name in ("R0", "delta", "rf"))
    hazard = np.asarray(draws["h"], dtype=float)
    rd = np.asarray(draws["rd"], dtype=np.int64)

    def horizons(stock: np.ndarray) -> np.ndarray:
        years = np.full(stock.size, window + 1, dtype=np.int64)
        depletes = (delta > 0) & (stock > 0)
        years[depletes] = np.minimum(np.ceil(stock[depletes] / delta[depletes]), window + 1)
        return years

    fresh = horizons(r0)
    post = np.where(rf * r0 > 0, horizons(rf * r0), 0)

    active, collapses, never, first = (np.empty(r0.size) for _ in range(4))
    for h in map(float, np.unique(hazard)):
        members = np.flatnonzero(hazard == h)
        for start in range(0, members.size, _BATCH):
            batch = members[start : start + _BATCH]
            active[batch], collapses[batch] = _span_totals(
                h, fresh[batch], post[batch], rd[batch], window
            )
        qpow = (1.0 - h) ** np.arange(window + 1)
        for horizon in map(int, np.unique(fresh[members])):
            same = members[fresh[members] == horizon]
            pmf, survived = _first_collapse(h, qpow, horizon, window)
            never[same] = survived
            first[same] = _truncated_mean(pmf, survived, window)

    return {
        "expected_duty_cycle": active / window,
        "expected_collapses": collapses,
        "prob_never_collapsed": never,
        "paper_style_mean_first_collapse": first,
    }


def ensemble_expected_metrics(
    draws: dict[str, np.ndarray],
    window: int = 1000,
) -> dict[str, float]:
    """Average exact metrics over a perturbed-parameter ensemble (Table 5 scheme)."""
    metrics = expected_metrics_by_draw(draws, window)
    return {
        "mean_expected_duty_cycle": float(metrics["expected_duty_cycle"].mean()),
        "mean_expected_collapses": float(metrics["expected_collapses"].mean()),
        "mean_prob_never_collapsed": float(metrics["prob_never_collapsed"].mean()),
        "paper_style_mean_first_collapse": float(
            metrics["paper_style_mean_first_collapse"].mean()
        ),
    }
