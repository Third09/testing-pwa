using System.Text.Json.Serialization;

namespace AttendAI.Desktop;

public class RosterPerson
{
    [JsonPropertyName("id")]
    public string Id { get; set; } = Guid.NewGuid().ToString();

    [JsonPropertyName("name")]
    public string Name { get; set; } = string.Empty;

    [JsonPropertyName("role")]
    public string Role { get; set; } = string.Empty;

    [JsonPropertyName("referencePhoto")]
    public string ReferencePhoto { get; set; } = string.Empty;

    [JsonPropertyName("descriptor")]
    public object? Descriptor { get; set; }

    [JsonPropertyName("createdAt")]
    public long CreatedAt { get; set; } = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

    [JsonPropertyName("updatedAt")]
    public long UpdatedAt { get; set; } = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
}

public class AttendanceLog
{
    [JsonPropertyName("id")]
    public string Id { get; set; } = string.Empty;

    [JsonPropertyName("personId")]
    public string PersonId { get; set; } = string.Empty;

    [JsonPropertyName("personName")]
    public string PersonName { get; set; } = string.Empty;

    [JsonPropertyName("personRole")]
    public string PersonRole { get; set; } = string.Empty;

    [JsonPropertyName("action")]
    public string Action { get; set; } = "in";

    [JsonPropertyName("timestamp")]
    public long Timestamp { get; set; }

    [JsonPropertyName("matched")]
    public bool Matched { get; set; }

    [JsonPropertyName("score")]
    public int Score { get; set; }

    [JsonPropertyName("method")]
    public string Method { get; set; } = string.Empty;

    [JsonPropertyName("reasoning")]
    public string Reasoning { get; set; } = string.Empty;

    [JsonPropertyName("note")]
    public string Note { get; set; } = string.Empty;

    [JsonPropertyName("snapshot")]
    public string Snapshot { get; set; } = string.Empty;
}

public class RosterResponse
{
    [JsonPropertyName("roster")]
    public List<RosterPerson> Roster { get; set; } = new();
}

public class LogsPayload
{
    [JsonPropertyName("logs")]
    public List<AttendanceLog> Logs { get; set; } = new();
}
