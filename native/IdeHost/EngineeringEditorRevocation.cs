using System;
using System.Threading;
using System.Threading.Tasks;

namespace TwinCatAssistant.Native
{
    internal static class EngineeringEditorRevocation
    {
        internal static async Task RevokeAsync(string profile,
            Func<object, string, string, CancellationToken, Task<bool>> control, Func<Task> stop)
        {
            var id = Guid.NewGuid().ToString("D");
            var revoked = await control(new { kind = "editor.revoke", requestId = id }, id, "editor-revoked", CancellationToken.None);
            // The host pipe is already closed. A failed privileged revoke also
            // stops the owned job so its broker cannot continue to run.
            if (!revoked && profile != "analysis") await stop();
        }
    }
}
