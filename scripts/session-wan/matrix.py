"""Run isolated Hub/Agent WAN trials. Run from the filebox repository root."""
import argparse
import concurrent.futures
import json
import math
import os
from pathlib import Path
import statistics
import subprocess
import sys


def summarize(rows):
    def latency(name, quantile):
        samples = sorted(t for row in rows for t in row['samples'][name]['first'])
        return round(samples[math.ceil(quantile * len(samples)) - 1]) if samples else '-'

    def mbps(name):
        return f"{statistics.mean(row[name]['Mbps'] for row in rows):.3f}"

    return [len(rows), mbps('wire'), mbps('preview'), latency('preview', .5),
            latency('preview', .95), mbps('forward'), latency('probe', .5),
            latency('probe', .95), mbps('sessions'),
            sum(len(row['errors']) for row in rows), sum(row['restarts'] for row in rows)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('build', help='directory containing release hub and agent')
    parser.add_argument('output', type=Path, help='new directory for raw JSON')
    parser.add_argument('--profiles', nargs='+', choices=['jitter', 'lossy', 'narrow', 'severe'],
                        default=['jitter', 'lossy', 'narrow'])
    parser.add_argument('--modes', nargs='+', choices=['off', 'idle', 'read', 'heavy'],
                        default=['off', 'idle', 'read', 'heavy'])
    parser.add_argument('--seeds', nargs='+', type=int, default=[301, 497, 823])
    parser.add_argument('--seconds', type=int, default=32)
    parser.add_argument('--jobs', type=int, default=4)
    parser.add_argument('--load', choices=['mixed', 'preview', 'file', 'forward', 'sessions'], default='mixed')
    args = parser.parse_args()
    if min(args.seeds) < 0 or min(args.seconds, args.jobs) < 1:
        parser.error('Seeds must be nonnegative. Duration and job count must be positive.')
    if args.load == 'sessions' and set(args.modes) - {'read', 'heavy'}:
        parser.error('Use --modes read heavy for the sessions workload.')
    for values in (args.profiles, args.modes, args.seeds):
        if len(values) != len(set(values)):
            parser.error('Duplicate trials would write the same output file.')
    args.output.mkdir(parents=True, exist_ok=False)
    env = {k: v for k, v in os.environ.items()
           if k.lower() not in {'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy'}}
    env['NO_PROXY'] = env['no_proxy'] = '127.0.0.1,localhost'

    def trial(profile, mode, seed):
        key = f'{profile}-{mode}-{seed}-{args.load}'
        print(key, file=sys.stderr, flush=True)
        command = ['node', 'scripts/session-wan/bench.mjs', args.build, profile, mode,
                   str(seed), str(args.seconds), args.load]
        result = subprocess.run(command, env=env, stdout=subprocess.PIPE, text=True)
        with (args.output / (key + '.json')).open('x') as output:
            output.write(result.stdout)
        result.check_returncode()
        return json.loads(result.stdout)

    groups = {(p, m): [] for p in args.profiles for m in args.modes}
    with concurrent.futures.ThreadPoolExecutor(args.jobs) as pool:
        for seed in args.seeds:
            for profile in args.profiles:
                runs = {m: pool.submit(trial, profile, m, seed) for m in args.modes}
                for mode, run in runs.items():
                    groups[profile, mode].append(run.result())
    print('Profile Mode Trials Wire Preview P50 P95 Forward ProbeP50 ProbeP95 Sessions Errors Reconnects')
    for (profile, mode), rows in groups.items():
        print(profile, mode, *summarize(rows))


if __name__ == '__main__':
    main()
