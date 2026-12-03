import json
from datetime import datetime
from zoneinfo import ZoneInfo

import httpx
import pytest
from pydantic import ValidationError

from app.plans import ai
from app.plans.dates import normalize_clock_dayparts
from app.plans.transcript_guard import safe_transcript_edit
from app.voice import service
from test_api import client


@pytest.mark.parametrize(('spoken', 'clock'), [
    ('в четыре дня', '16:00'), ('в 04:00 дня', '16:00'),
    ('в четыре часа дня', '16:00'), ('в семь часов утра', '07:00'),
    ('в четыре ночи', '04:00'), ('в 04:00 ночи', '04:00'),
    ('в семь вечера', '19:00'), ('в 07:00 вечера', '19:00'),
    ('в семь утра', '07:00'), ('в 07:00 утра', '07:00'),
    ('в двенадцать дня', '12:00'), ('в двенадцать ночи', '00:00'),
])
@pytest.mark.parametrize('zone', ['Asia/Tomsk', 'Europe/Moscow'])
def test_separate_title_and_broken_model_end_prepare_confirm_and_read(client, monkeypatch, spoken, clock, zone):
    api, _ = client
    source = f'На 6 декабря, блядь, поставь {spoken}, нахуй. Тестовое занятие школа Адамант.'
    monkeypatch.setattr(ai.AIPlanner, 'normalize', lambda self, text: (text, ''))
    monkeypatch.setattr(ai.config, 'AI_PROVIDER', 'gigachat')
    broken = {'tasks': [{'title': 'Тестовое занятие школа Адамант',
                        'start': '2026-12-06T16:00:00+07:00', 'end': '2026-12-06T05:00:00+07:00'}],
              'note': '', 'needs_clarification': False}
    monkeypatch.setattr(ai, 'ai_post', lambda url, **kw: httpx.Response(200,
        request=httpx.Request('POST', url), json={'message': {'content': json.dumps(broken)}}))
    response = api.post('/api/commands', json={'text': source, 'timezone': zone})
    assert response.status_code == 200, response.text
    plan = response.json()['plan']
    event = plan['tasks'][0]
    local = datetime.fromisoformat(event['start']).astimezone(ZoneInfo(zone))
    assert local.strftime('%m-%d %H:%M') == f'12-06 {clock}'
    saved = api.post('/api/plans/' + plan['id'] + '/confirm', json={'tasks': plan['tasks']})
    assert saved.status_code == 200, saved.text
    assert api.get('/api/tasks').json()[0]['start'] == event['start']


def test_wrong_order_recover_from_spoken_range_only():
    value = {'tasks': [{'title': 'Занятие', 'start': '2026-12-06T16:00:00+07:00',
                       'end': '2026-12-06T05:00:00+07:00'}], 'note': '', 'needs_clarification': False}
    plan = ai.parse_plan(json.dumps(value), 'На 6 декабря с четырёх дня до пяти дня. Занятие.', 'Asia/Tomsk')
    assert [getattr(plan.tasks[0], k).astimezone(ZoneInfo('Asia/Tomsk')).strftime('%H:%M')
            for k in ('start', 'end')] == ['16:00', '17:00']
    with pytest.raises(ValidationError):
        ai.parse_plan(json.dumps(value), 'На 6 декабря занятие на два часа.', 'Asia/Tomsk')


def test_spoken_dayparts_and_durations_are_preserved():
    assert safe_transcript_edit('В семь вечера занятие.', 'В 07:00 вечера занятие.')
    assert not safe_transcript_edit('В семь вечера занятие.', 'В 07:00 утра занятие.')
    assert normalize_clock_dayparts('В четыре ночи') == 'В 04:00'
    assert normalize_clock_dayparts('Уеду на четыре дня') == 'Уеду на четыре дня'
    assert normalize_clock_dayparts('Четыре дня отпуска') == 'Четыре дня отпуска'


def test_whisper_primary_does_not_call_gigaam(monkeypatch):
    monkeypatch.setenv('SPEECH_ENGINE', 'whisper')
    monkeypatch.setattr(service, 'whisper_transcribe', lambda audio: {'text': 'Завтра в семь вечера занятие', 'engine': 'Whisper Small', 'warning': ''})
    def forbidden(*args, **kwargs):
        pytest.fail('Whisper primary must not wait for GigaAM')
    monkeypatch.setattr(service.httpx, 'post', forbidden)
    result = service._transcribe_audio(b'audio')
    assert result['engine'] == 'Whisper Small' and result['seconds'] >= 0


def test_whisper_empty_audio_does_not_invent_events(monkeypatch):
    import io
    import wave
    output = io.BytesIO()
    with wave.open(output, 'wb') as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(16000)
        audio.writeframes(b'\0\0' * 16000)
    class Model:
        def transcribe(self, *args, **kwargs):
            return iter([]), None
    monkeypatch.setattr(service, 'get_model', lambda: Model())
    with pytest.raises(service.HTTPException) as error:
        service.whisper_transcribe(output.getvalue())
    assert error.value.status_code == 422
    assert 'Речь не обнаружена' in error.value.detail
