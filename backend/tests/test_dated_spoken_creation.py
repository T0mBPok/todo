from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from app.commands.matching import dated_daypart_creation
from test_api import client


@pytest.mark.parametrize(('time', 'expected'), [
    ('на четыре дня', '16:00'), ('на 4 дня', '16:00'),
    ('в четыре дня', '16:00'), ('в четыре ночи', '04:00'),
    ('на семь вечера', '19:00'), ('в семь утра', '07:00'),
    ('на 04:00 дня', '16:00'),
])
def test_screenshot_creates_draft_without_any_ai_or_time_review(client, monkeypatch, time, expected):
    api, _ = client
    def forbidden(*args, **kwargs):
        pytest.fail('A complete simple dated event must not depend on AI availability')
    monkeypatch.setattr('app.plans.ai.AIPlanner.normalize', forbidden)
    monkeypatch.setattr('app.plans.ai.AIPlanner.generate', forbidden)
    monkeypatch.setattr('app.commands.grounded_ai.interpret_calendar', forbidden)
    text = f'На воскресенье, на этой неделе, {time} пробное занятие в школу.'
    response = api.post('/api/commands', json={'text': text, 'timezone': 'Asia/Tomsk'})
    assert response.status_code == 200, response.text
    plan = response.json()['plan']
    assert response.json()['kind'] == 'plan'
    assert plan['review'] == []
    assert api.get('/api/tasks').json() == []
    saved = api.post('/api/plans/' + plan['id'] + '/confirm', json={'tasks': plan['tasks']})
    assert saved.status_code == 200, saved.text
    event = api.get('/api/tasks').json()[0]
    start = datetime.fromisoformat(event['start']).astimezone(ZoneInfo('Asia/Tomsk'))
    assert start.weekday() == 6 and start.strftime('%H:%M') == expected
    assert event['title'] == 'Пробное занятие в школу'


@pytest.mark.parametrize('text', [
    'На воскресенье поездка на четыре дня.',
    'Уеду на четыре дня.',
    'Запланируй поездку на четыре дня.',
    'На воскресенье на четыре дня перенеси занятие.',
    'На воскресенье в четыре дня удали пробное занятие.',
    'На воскресенье в четыре дня пробное занятие на полчаса.',
    'На воскресенье в четыре дня пробное занятие на два часа.',
    'На воскресенье в четыре дня занятие и встреча.',
    'На воскресенье в четыре дня это событие.',
    'На воскресенье в четыре дня занятие?',
])
def test_duration_mutations_multi_event_and_questions_keep_general_path(text):
    assert dated_daypart_creation(text) is None


@pytest.mark.parametrize('text', ['Поставь событие на 4 дня.', 'Поставь событие на четыре дня.',
                                 'Поставь пробное занятие на воскресенье на четыре дня.'])
def test_imperative_dayparts_create_without_ai_or_review(client, monkeypatch, text):
    api, _ = client
    def forbidden(*args, **kwargs):
        pytest.fail('A simple event must not depend on AI availability')
    monkeypatch.setattr('app.plans.ai.AIPlanner.normalize', forbidden)
    monkeypatch.setattr('app.commands.grounded_ai.interpret_calendar', forbidden)
    result = api.post('/api/commands', json={'text': text, 'timezone': 'Asia/Tomsk'})
    assert result.status_code == 200, result.text
    plan = result.json()['plan']
    assert plan['review'] == []
    assert datetime.fromisoformat(plan['tasks'][0]['start']).astimezone(ZoneInfo('Asia/Tomsk')).strftime('%H:%M') == '16:00'
