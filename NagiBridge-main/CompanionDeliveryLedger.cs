#nullable enable

using System;
using System.Collections.Generic;

namespace NagiBridge;

/// <summary>
/// Bounded in-memory idempotency keys for external companion deliveries.
/// The ledger never stores message bodies and intentionally resets with the mod process.
/// </summary>
public sealed class CompanionDeliveryLedger
{
    private readonly object _gate = new();
    private readonly HashSet<string> _delivered = new(StringComparer.Ordinal);
    private readonly HashSet<string> _inFlight = new(StringComparer.Ordinal);
    private readonly Queue<string> _deliveryOrder = new();
    private readonly int _limit;

    public CompanionDeliveryLedger(int limit = 512)
    {
        _limit = Math.Max(20, limit);
    }

    public int DeliveredCount
    {
        get
        {
            lock (_gate)
                return _delivered.Count;
        }
    }

    public bool TryBegin(string? deliveryKey)
    {
        var key = Normalize(deliveryKey);
        if (key.Length == 0)
            return true;

        lock (_gate)
        {
            if (_delivered.Contains(key) || _inFlight.Contains(key))
                return false;
            _inFlight.Add(key);
            return true;
        }
    }

    public void Commit(string? deliveryKey)
    {
        var key = Normalize(deliveryKey);
        if (key.Length == 0)
            return;

        lock (_gate)
        {
            _inFlight.Remove(key);
            if (!_delivered.Add(key))
                return;
            _deliveryOrder.Enqueue(key);
            while (_deliveryOrder.Count > _limit)
            {
                var expired = _deliveryOrder.Dequeue();
                _delivered.Remove(expired);
            }
        }
    }

    public void Abort(string? deliveryKey)
    {
        var key = Normalize(deliveryKey);
        if (key.Length == 0)
            return;
        lock (_gate)
            _inFlight.Remove(key);
    }

    public bool IsDelivered(string? deliveryKey)
    {
        var key = Normalize(deliveryKey);
        if (key.Length == 0)
            return false;
        lock (_gate)
            return _delivered.Contains(key);
    }

    private static string Normalize(string? deliveryKey)
    {
        return deliveryKey?.Trim() ?? "";
    }
}
