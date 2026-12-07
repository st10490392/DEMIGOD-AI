#!/usr/bin/env python3
"""
Export MT5 candles to fund/data/clean/<SYMBOL>_<TF>.csv in UTC.

Run this on the Windows machine where your Headway / funded MT5 terminal is installed:

    pip install MetaTrader5 pandas
    python scripts/mt5_export.py --symbols EURUSD,GBPUSD,XAUUSD,NAS100,US30,SPX500 \
        --years 4 --server-utc-offset-hours 2

IMPORTANT: MT5 timestamps are BROKER SERVER TIME, not UTC. You must pass the broker's
offset from UTC (check the time on Market Watch vs UTC; many brokers are UTC+2 / UTC+3
with US daylight saving). A wrong offset shifts every session window and fakes or
destroys the edge. Symbol names differ by broker (e.g. "EURUSD.m" or "US100"):
use --map "NAS100=US100,US30=DJ30,SPX500=US500" to map yours to the fund names.

If your broker's offset changes with daylight saving, export in chunks or ask your broker
for a fixed-offset feed. Never fill missing bars with guessed prices.
"""
import argparse
import datetime as dt
import os
import sys

try:
    import MetaTrader5 as mt5
    import pandas as pd
except ImportError:
    sys.exit("Install dependencies first: pip install MetaTrader5 pandas")

TIMEFRAMES = {
    "M5": mt5.TIMEFRAME_M5,
    "M15": mt5.TIMEFRAME_M15,
    "H1": mt5.TIMEFRAME_H1,
    "H4": mt5.TIMEFRAME_H4,
    "D1": mt5.TIMEFRAME_D1,
}


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--symbols", default="EURUSD,GBPUSD,XAUUSD,NAS100,US30,SPX500")
    p.add_argument("--timeframes", default="M15,H1,H4,D1")
    p.add_argument("--years", type=float, default=4)
    p.add_argument("--server-utc-offset-hours", type=float, required=True)
    p.add_argument("--map", default="", help="fund=broker pairs, e.g. NAS100=US100,US30=DJ30")
    p.add_argument("--out", default=os.path.join("fund", "data", "clean"))
    args = p.parse_args()

    broker_name = dict(pair.split("=") for pair in args.map.split(",") if pair)
    if not mt5.initialize():
        sys.exit(f"MT5 initialize failed: {mt5.last_error()}")
    os.makedirs(args.out, exist_ok=True)
    start = dt.datetime.utcnow() - dt.timedelta(days=365.25 * args.years)
    end = dt.datetime.utcnow() + dt.timedelta(days=1)
    offset = dt.timedelta(hours=args.server_utc_offset_hours)
    log = []

    for sym in args.symbols.split(","):
        broker_sym = broker_name.get(sym, sym)
        mt5.symbol_select(broker_sym, True)
        for tf in args.timeframes.split(","):
            rates = mt5.copy_rates_range(broker_sym, TIMEFRAMES[tf], start + offset, end + offset)
            if rates is None or len(rates) == 0:
                print(f"  {sym} {tf}: no data ({mt5.last_error()})")
                continue
            df = pd.DataFrame(rates)
            # copy_rates_* returns server time encoded as if it were UTC: subtract the offset.
            df["time"] = pd.to_datetime(df["time"], unit="s") - pd.to_timedelta(offset)
            df["time"] = df["time"].dt.strftime("%Y-%m-%dT%H:%M:%S.000Z")
            out = df.rename(columns={"tick_volume": "volume"})[["time", "open", "high", "low", "close", "volume"]]
            path = os.path.join(args.out, f"{sym}_{tf}.csv")
            out.to_csv(path, index=False)
            print(f"  {sym} {tf}: {len(out)} bars -> {path}")
            log.append(f"- {sym} {tf}: {len(out)} bars from MT5 ({broker_sym}), server offset UTC+{args.server_utc_offset_hours}, downloaded {dt.datetime.utcnow().isoformat()}Z")

    mt5.shutdown()
    src = os.path.join(os.path.dirname(args.out.rstrip(os.sep)), "sources.md")
    with open(src, "a", encoding="utf-8") as f:
        f.write("\n".join(log) + "\n")
    print(f"Logged sources to {src}. Next: npm run fund -- check-data --file {args.out}/EURUSD_M15.csv --tf M15")


if __name__ == "__main__":
    main()
