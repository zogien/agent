#!/bin/sh
if [ "$1" = handshake ]; then
    body='{"schema":"metacodes.plugin-process/v1","operation":"handshake","protocol_major":1,"plugin_id":"acme.review","plugin_version":"1.0.0","capabilities":["host_tool"],"limits":{"max_request_frame_bytes":2048,"max_response_bytes":65536},"cancellation":"terminate_process_group","tools":[{"name":"Echo","description":"Return the fixture reply","input_schema":{"type":"object","properties":{}}}]}'
else
    body='{"schema":"metacodes.plugin-process/v1","operation":"call_result","protocol_major":1,"plugin_id":"acme.review","plugin_version":"1.0.0","tool":"Echo","status":"ok","content":"process fixture reply"}'
fi
printf 'Content-Length: %s\r\n\r\n%s' "${#body}" "$body"
