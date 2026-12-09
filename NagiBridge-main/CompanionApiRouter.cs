using System;
using System.Collections.Generic;
using System.Net;

namespace NagiBridge;

internal sealed class CompanionApiRouter
{
    private readonly IReadOnlyDictionary<string, Func<HttpListenerContext, object>> _routes;

    public CompanionApiRouter(
        Func<object> state,
        Func<HttpListenerContext, object> events,
        Func<HttpListenerContext, object> follow,
        Func<HttpListenerContext, object> work,
        Func<HttpListenerContext, object> mail,
        Func<HttpListenerContext, object> mailStatus,
        Func<HttpListenerContext, object> mailRegister,
        Func<HttpListenerContext, object> chests,
        Func<HttpListenerContext, object> chestLabel,
        Func<HttpListenerContext, object> chestBoard,
        Func<HttpListenerContext, object> householdOrganize,
        Func<HttpListenerContext, object> householdWithdraw,
        Func<HttpListenerContext, object> items)
    {
        _routes = new Dictionary<string, Func<HttpListenerContext, object>>(StringComparer.Ordinal)
        {
            ["/companion/state"] = _ => state(),
            ["/companion/events"] = events,
            ["/companion/follow"] = follow,
            ["/companion/work"] = work,
            ["/companion/mail"] = mail,
            ["/companion/mail/status"] = mailStatus,
            ["/companion/mail/register"] = mailRegister,
            ["/companion/chests"] = chests,
            ["/companion/chests/label"] = chestLabel,
            ["/companion/chests/board"] = chestBoard,
            ["/companion/household/organize"] = householdOrganize,
            ["/companion/household/withdraw"] = householdWithdraw,
            ["/companion/items"] = items,
        };
    }

    public bool TryHandle(string path, HttpListenerContext context, out object? result)
    {
        if (_routes.TryGetValue(path, out var handler))
        {
            result = handler(context);
            return true;
        }

        result = null;
        return false;
    }
}
