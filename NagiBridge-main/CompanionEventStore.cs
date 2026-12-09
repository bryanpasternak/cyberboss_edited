using System;
using System.Collections.Generic;
using System.Linq;
using StardewValley;

namespace NagiBridge;

/// <summary>Small in-memory event stream consumed by the local Cyberboss bridge.</summary>
internal sealed class CompanionEventStore
{
    private readonly object _gate = new();
    private readonly Queue<Dictionary<string, object?>> _events = new();
    private readonly int _limit;
    private long _latestSeq;

    public CompanionEventStore(int limit = 200)
    {
        _limit = Math.Max(20, limit);
    }

    public long Add(string type, object? data = null, Farmer? actor = null)
    {
        if (string.IsNullOrWhiteSpace(type))
            return _latestSeq;

        lock (_gate)
        {
            var entry = new Dictionary<string, object?>
            {
                ["seq"] = ++_latestSeq,
                ["type"] = type.Trim(),
                ["at"] = DateTime.UtcNow.ToString("O"),
                ["actorId"] = actor?.UniqueMultiplayerID,
                ["actorName"] = actor?.Name,
                ["data"] = data
            };
            _events.Enqueue(entry);
            while (_events.Count > _limit)
                _events.Dequeue();
            return _latestSeq;
        }
    }

    public object ReadAfter(long afterSeq)
    {
        lock (_gate)
        {
            var events = _events
                .Where(entry => Convert.ToInt64(entry["seq"] ?? 0L) > afterSeq)
                .ToArray();
            var oldestSeq = _events.Count > 0
                ? Convert.ToInt64(_events.Peek()["seq"] ?? 0L)
                : _latestSeq;
            return new
            {
                ok = true,
                after = afterSeq,
                oldestSeq,
                latestSeq = _latestSeq,
                truncated = afterSeq > 0 && _events.Count > 0 && afterSeq < oldestSeq - 1,
                events
            };
        }
    }
}
