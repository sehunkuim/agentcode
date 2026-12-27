using System;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;

internal static class SshPrompt
{
    private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);

    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            string name = Environment.GetEnvironmentVariable("AGENTCODE_PROMPT_PIPE");
            if (name == null && args.Length == 1 && args[0] == "--pick-key")
                return PickKey();
            if (name == null || !Regex.IsMatch(name, @"\Aagentcode-ssh-[0-9a-fA-F]{32}\z"))
                return 1;

            using (var pipe = new NamedPipeClientStream(".", name, PipeDirection.InOut))
            {
                pipe.Connect(4000);
                string prompt = Convert.ToBase64String(Utf8.GetBytes(string.Join(" ", args)));
                WriteLine(pipe, prompt);
                // Require a complete line so a disconnect cannot submit a partial answer.
                var line = new StringBuilder();
                int c;
                while ((c = pipe.ReadByte()) != '\n')
                {
                    if (c < 0 || c > 127 || line.Length >= 65536) return 1;
                    line.Append((char)c);
                }
                string encoded = line.ToString();
                if (encoded.EndsWith("\r", StringComparison.Ordinal))
                    encoded = encoded.Substring(0, encoded.Length - 1);
                byte[] bytes = Convert.FromBase64String(encoded);
                if (bytes.Length == 0 || Convert.ToBase64String(bytes) != encoded) return 1;
                string answer = Utf8.GetString(bytes);
                if (answer.IndexOfAny(new[] { '\0', '\n', '\r' }) >= 0) return 1;
                WriteLine(Console.OpenStandardOutput(), answer);
                return 0;
            }
        }
        catch (Exception)
        {
            // SSH_ASKPASS signals cancellation and errors by exit status only.
            return 1;
        }
    }

    private static void WriteLine(Stream stream, string value)
    {
        byte[] bytes = Utf8.GetBytes(value + "\n");
        stream.Write(bytes, 0, bytes.Length);
        stream.Flush();
    }

    private static int PickKey()
    {
        Application.EnableVisualStyles();
        using (var dialog = new OpenFileDialog())
        {
            dialog.Title = "Select SSH private key";
            dialog.InitialDirectory = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".ssh");
            dialog.RestoreDirectory = true;
            if (dialog.ShowDialog() == DialogResult.OK)
                WriteLine(Console.OpenStandardOutput(), dialog.FileName);
            return 0;
        }
    }
}
