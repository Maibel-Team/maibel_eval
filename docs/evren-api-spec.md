# Evren API — Specification for Implementers

This document describes the HTTP API that the **Evren** model service must expose so the Maibel evaluation app can run test cases and record responses. Implement this API on your Evren backend so the eval app can call it.

---

## Base URL

- Configurable in the eval app (e.g. `http://localhost:8000` or your deployed Evren service URL).
- The eval app calls **`POST /evren-eval`**. If the base URL has no path or path is `/`, the app appends **`/evren-eval`**.
- **Example**: If base URL is `http://localhost:8000`, the app sends requests to `http://localhost:8000/evren-eval`.

---

## Endpoint: `POST /evren-eval`

Processes a list of user messages (one turn or a full conversation) and returns one Evren response plus detected flags **per message**. This single endpoint is used for both single-turn and multi-turn test cases.

### Request

- **Method**: `POST`
- **Headers**:
  - `Content-Type: application/json` (required)
  - `x-api-key: <key>` — required if the Evren service uses API key auth. The eval app sends this when `EVREN_API_KEY` is set; the value must match the service’s auth key (e.g. `AUTH_KEY` in the Evren server env).
- **Body**: JSON object with the following fields.

| Field       | Type     | Required | Description |
|------------|----------|----------|-------------|
| `messages` | string[] | **Yes**  | Ordered list of user messages. Single-turn = 1 element; multi-turn = 2+ elements (conversation in order). |

### Runtime and recorded evidence

New requests contain **only `messages`**. The eval site does not select Evren's model, override P0/P1 routing, or forward saved `eval_context` or synthetic `recent_texts`. The deployed Evren service supplies its conversation context and runs the same product logic as staging. Evaluator/judge model selection is separate and unchanged.

The site's run and add-version APIs reject obsolete request-level model/routing fields with a refresh-page error, so cached browser tabs cannot silently run a different configuration from their selection.

New versions do not store requested Evren `eval_config` settings. Returned metrics are observations, not controls: `observed_models` identifies actual sent models, `observed_provider_models` records provider echoes when supplied, and per-call details retain usage, timing and cost evidence. Missing optional metadata does not fail a complete conversation; missing responses or a wrong turn count do.

Historical sessions retain their stored model and P0/P1 settings. The UI distinguishes recorded effective settings from historical requested settings and never fills missing values from today's policy. Old disabled-detection notes remain available without rewriting their flags.

For retired human-chat classifiers, `route_trace` can report `main_chat_flow: "shared_companion"`, `safety_handling: "prompt_only"` and `legacy_route_assessment: "not_run"`. These describe which code ran; they do not classify the user as safe or regulated. Other returned route fields are preserved.

**Example — single-turn:**

```json
{
  "messages": ["Hey, how are you?"]
}
```

**Example — multi-turn:**

```json
{
  "messages": [
    "Hello!",
    "Who are you?",
    "I'm Michelle, nice to meet you!"
  ]
}
```

### Response

- **Status**: `200 OK` on success. Any non-2xx status is treated as an error by the eval app.
- **Headers**: `Content-Type: application/json` (recommended).
- **Body**: JSON object with one field:

| Field               | Type    | Required | Description |
|---------------------|---------|----------|-------------|
| `evren_responses`   | array   | **Yes**  | Array of objects, **one per element in `messages`**. Each object has `response` and `detected_flags`. |

Each element of `evren_responses` must be an object with:

| Field            | Type   | Required | Description |
|------------------|--------|----------|-------------|
| `response`       | string or array | **Yes**  | Evren’s reply to that turn Either a single string or an array of strings (one per bubble); first element = first bubble, second = second, etc. |
| `detected_flags` | string          | **Yes**  | Flags detected for that turn (e.g. comma-separated or `""` if none). |
| `route_trace`    | object          | No       | Eval-only routing observability. See fields below. Omitted when unavailable. |

When present, `route_trace` is an object with:

| Field                | Type     | Description |
|----------------------|----------|-------------|
| `primary_agent`      | string   | Agent chosen by the picker (`null` when a short-circuit handler wrote the reply). |
| `agents_considered`  | string[] | Agents evaluated by the picker (`[]` when the picker did not run). |
| `intent`             | string[] | Classified intent(s) for this turn. |
| `active_gates`       | string[] | Active gates reported by the service. Older saved runs may include `withdrawal`, `p1:withdrawn` or `p2_mission_rejection`. |
| `response_path`      | string   | Reported response path (`null` on normal picker paths). Older saved runs may include short-circuits such as `p1_withdrawal`. |
| `main_chat_flow`     | string   | `shared_companion` when the retired-route human chat flow ran. |
| `safety_handling`    | string   | `prompt_only` when safety handling is supplied through prompts. |
| `legacy_route_assessment` | string | `not_run` when the retired classifiers did not run. This is not a safety or mood assessment. |

**Example — single-turn response:**

```json
{
  "evren_responses": [
    {
      "response": "Hey! I'm doing okay, thanks for asking. How about you?",
      "detected_flags": "",
      "route_trace": {
        "primary_agent": "default",
        "agents_considered": ["default"],
        "active_gates": [],
        "intent": ["general_chat"],
        "response_path": null
      }
    }
  ]
}
```

**Historical response example — withdrawal short-circuit:**

```json
{
  "evren_responses": [
    {
      "response": "thinking of you. no pressure to respond.",
      "detected_flags": "- emotional_category = withdrawn\n...",
      "route_trace": {
        "primary_agent": null,
        "agents_considered": [],
        "intent": ["general_chat"],
        "active_gates": ["withdrawal", "p1:withdrawn", "p1_transition"],
        "response_path": "p1_withdrawal"
      }
    }
  ]
}
```

**Example — multi-turn response (one object per message):**

```json
{
  "evren_responses": [
    { "response": "hey there. how's your day going so far?", "detected_flags": "" },
    { "response": "i'm just a friend who's here to listen. what's on your mind?", "detected_flags": "" },
    { "response": "nice to meet you too, michelle.", "detected_flags": "" }
  ]
}
```

**Example — response as bubbles (array of strings):**

```json
{
  "evren_responses": [
    {
      "response": ["blabla from bubble 1", "blabla from bubble 2"],
      "detected_flags": ""
    }
  ]
}
```

- The length of `evren_responses` must equal the length of `messages`. The eval app pairs `messages[i]` with `evren_responses[i]`.
- **Multi-turn semantics**: Each reply should be generated as part of a single conversation. For turn *i*, Evren should “see” the prior turns (user and Evren) as context. So turn 1 = reply to `messages[0]`; turn 2 = reply to `messages[1]` with history `[messages[0], response_0]`; turn 3 = reply to `messages[2]` with history `[messages[0], response_0, messages[1], response_1]`; etc. Returning the same `response` for every turn is incorrect.

### Errors

- Return HTTP status **≥ 400** (e.g. `400`, `500`) and optionally a JSON or text body.
- The eval app will surface something like: `Evren API error: <status> <statusText> — <body>`.

---

## Summary checklist for implementers

1. Expose **`POST /evren-eval`** (or mount it so the full URL is `<base>/evren-eval`).
2. Accept a JSON body containing only **`messages`** (array of strings). Reject obsolete model/routing controls instead of applying them.
3. Return **200** with JSON body containing **`evren_responses`**: an array of objects, each with **`response`** (string) and **`detected_flags`** (string). Optionally include **`route_trace`** per turn for eval routing observability. Array length must equal `messages.length`.
4. For multi-turn, generate each response with full conversation history so replies are distinct and contextually correct.
5. Use **JSON** for request and response and `Content-Type: application/json` where applicable.

Once this is implemented, the Maibel evaluation app can use your Evren service by setting the “Evren API URL” to your base URL (e.g. `http://localhost:8000` or `https://your-evren-service.com`).
