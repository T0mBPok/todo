import json
from datetime import datetime
from zoneinfo import ZoneInfo

import httpx
import pytest

from app.plans import content
from app.commands.matching import explicit_scheduled_creation
from test_api import client


def model(monkeypatch, title, description):
    requests = []
    def respond(url, **kwargs):
        requests.append(kwargs)
        return httpx.Response(200, request=httpx.Request('POST', url), json={
            'message': {'content': json.dumps({'title': title, 'description': description})}})
    monkeypatch.setattr(content, 'ai_post', respond)
    return requests


def test_screenshot_title_omits_scheduling_word_and_keeps_wall_time(client, monkeypatch):
    api, _ = client
    source = 'На воскресенье, на 04:00 дня поставим пробное занятие в Адамант.'
    calls = model(monkeypatch, 'Пробное занятие в Адамант', '')
    def forbidden(*args, **kwargs):
        pytest.fail('A new event must never select an existing one')
    monkeypatch.setattr('app.commands.grounded_ai.interpret_calendar', forbidden)
    result = api.post('/api/commands', json={'text': source, 'timezone': 'Asia/Tomsk'})
    assert result.status_code == 200, result.text
    plan = result.json()['plan']
    assert plan['review'] == []
    assert plan['tasks'][0]['title'] == 'Пробное занятие в Адамант'
    assert datetime.fromisoformat(plan['tasks'][0]['start']).astimezone(ZoneInfo('Asia/Tomsk')).strftime('%H:%M') == '16:00'
    payload = json.loads(calls[0]['json']['messages'][1]['content'])
    assert payload == {'title': 'Пробное занятие в Адамант', 'description': ''}


def test_friday_this_week_creates_workout_and_does_not_move_selected_iotpr(client, monkeypatch):
    api, _ = client
    existing = api.post('/api/tasks', json={'title': 'ИОТПР', 'start': '2098-12-05T12:00:00+07:00', 'end': '2098-12-05T13:00:00+07:00'}).json()
    model(monkeypatch, 'Тренировка в зале', '')
    def forbidden(*args, **kwargs):
        pytest.fail('Explicit creation entered calendar management')
    monkeypatch.setattr('app.commands.grounded_ai.interpret_calendar', forbidden)
    monkeypatch.setattr('app.plans.ai.AIPlanner.generate', forbidden)
    source = 'На пятницу на этой неделе поставь тренировку в зале на 10:00 утра.'
    assert explicit_scheduled_creation(source)
    result = api.post('/api/commands', json={'text': source, 'timezone': 'Asia/Tomsk', 'context_task_id': existing['id']})
    assert result.status_code == 200, result.text
    assert result.json()['kind'] == 'plan'
    plan = result.json()['plan']
    saved = api.post('/api/plans/' + plan['id'] + '/confirm', json={'tasks': plan['tasks']})
    assert saved.status_code == 200, saved.text
    events = api.get('/api/tasks').json()
    assert next(event for event in events if event['id'] == existing['id']) == existing
    assert len(events) == 2


@pytest.mark.parametrize('marker', ['В описании укажи', 'Описание:', 'Описание'])
def test_description_is_separate_and_its_dates_and_times_cannot_move_event(client, monkeypatch, marker):
    api, _ = client
    details = 'Взять паспорт и форму. Не брать ноутбук. Адрес Ленина 10, завтра в 19:00 позвонить администратору.'
    calls = model(monkeypatch, 'Пробное занятие в Адамант', details)
    source = f'На воскресенье на четыре дня поставим пробное занятие в Адамант. {marker} {details}'
    result = api.post('/api/commands', json={'text': source, 'timezone': 'Asia/Tomsk'})
    assert result.status_code == 200, result.text
    plan = result.json()['plan']
    assert plan['review'] == [] and len(plan['tasks']) == 1
    event = plan['tasks'][0]
    assert event['title'] == 'Пробное занятие в Адамант'
    assert event['description'] == details
    assert datetime.fromisoformat(event['start']).astimezone(ZoneInfo('Asia/Tomsk')).weekday() == 6
    assert datetime.fromisoformat(event['start']).astimezone(ZoneInfo('Asia/Tomsk')).strftime('%H:%M') == '16:00'
    saved = api.post('/api/plans/' + plan['id'] + '/confirm', json={'tasks': plan['tasks']})
    assert saved.status_code == 200, saved.text
    assert api.get('/api/tasks').json()[0]['description'] == details
    assert json.loads(calls[0]['json']['messages'][1]['content'])['description'] == details


def test_neural_editor_can_move_details_from_title_to_description(monkeypatch):
    model(monkeypatch, 'Пробное занятие в Адамант', 'Взять паспорт и форму.')
    result = content.extract_event_content('Поставим пробное занятие в Адамант, взять паспорт и форму')
    assert result.title == 'Пробное занятие в Адамант'
    assert result.description == 'Взять паспорт и форму.'


@pytest.mark.parametrize('bad_description', ['', 'Взять паспорт.', 'Взять паспорт и форму. Брать ноутбук.'])
def test_editor_cannot_drop_details_or_negation(monkeypatch, bad_description):
    details = 'Взять паспорт и форму. Не брать ноутбук.'
    model(monkeypatch, 'Пробное занятие', bad_description)
    result = content.extract_event_content('Поставим пробное занятие', details)
    assert result.description == details


def test_offline_editor_still_removes_command_and_preserves_description():
    result = content.extract_event_content('Давай поставим пробное занятие в Адамант', 'Взять паспорт. Не брать ноутбук.')
    assert result.title == 'Пробное занятие в Адамант'
    assert result.description == 'Взять паспорт. Не брать ноутбук.'


@pytest.mark.parametrize('source', ['В пятницу поставь этой задаче время на 10:00.', 'Добавь в описание на пятницу в 10:00.', 'В пятницу перенеси тренировку на 10:00.'])
def test_existing_event_mutations_are_not_new_events(source):
    assert not explicit_scheduled_creation(source)
