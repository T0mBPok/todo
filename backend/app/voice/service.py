from functools import lru_cache
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock
import os
import re
from collections import Counter
from app.core.request_logging import log_dependency, log_result_rejection
import av
import httpx
from time import perf_counter
from fastapi import HTTPException

_lock = Lock()

@lru_cache(maxsize=1)
def get_model():
    from faster_whisper import WhisperModel
    return WhisperModel('/models/whisper-medium',
                        device='cpu', compute_type='int8', cpu_threads=2, local_files_only=True)

def whisper_transcribe(audio: bytes):
    started = perf_counter()
    with TemporaryDirectory() as directory:
        path = Path(directory) / 'recording.audio'
        path.write_bytes(audio)
        try:
            # Reject unreadable uploads before loading a large model into RAM.
            with av.open(str(path)) as container:
                if not container.streams.audio:
                    raise ValueError('No audio stream')
            with _lock:
                segments, _ = get_model().transcribe(str(path), language='ru', vad_filter=True,
                    beam_size=5, temperature=0, condition_on_previous_text=False,
                    initial_prompt='Планирование задач на русском языке. Занятия, пара в университете, волейбол, баскетбол, тренировка, встреча. Дни: завтра, суббота, воскресенье.')
                text = ' '.join(segment.text.strip() for segment in segments).strip()
        except (ValueError, av.error.FFmpegError) as error:
            log_dependency('whisper', 'transcribe', started, 422, 'invalid_audio')
            raise HTTPException(422, 'Не удалось прочитать аудио. Попробуйте записать ещё раз.') from error
        except Exception as error:
            log_dependency('whisper', 'transcribe', started, 503, type(error).__name__)
            raise HTTPException(503, 'Локальное распознавание недоступно. Проверьте логи backend.') from error
    if not text:
        log_dependency('whisper', 'transcribe', started, 422, 'no_speech')
        raise HTTPException(422, 'Речь не обнаружена. Говорите ближе к микрофону и повторите запись.')
    log_dependency('whisper', 'transcribe', started, 200)
    return {'text': text, 'engine':'Whisper Medium', 'warning':''}


def _transcribe_audio(audio: bytes):
    started = perf_counter()
    engine = os.getenv('SPEECH_ENGINE', 'whisper').strip().lower()
    if engine not in {'whisper', 'gigaam'}:
        raise HTTPException(503, 'На сервере указан неизвестный движок распознавания речи.')
    if engine == 'whisper':
        result = whisper_transcribe(audio)
        result['seconds'] = round(perf_counter() - started, 2)
        return result
    speech_url = os.getenv('SPEECH_URL', 'http://speech:8001').rstrip('/')
    use_fallback = os.getenv('SPEECH_LOCAL_FALLBACK', '1') == '1'
    if not speech_url:
        if not use_fallback:
            log_dependency('gigaam', 'transcribe', started, outcome='missing_config')
            raise HTTPException(503, 'Распознавание речи отключено на сервере. Введите команду текстом.')
        result = whisper_transcribe(audio)
        result['seconds'] = round(perf_counter() - started, 2)
        return result
    status = None
    try:
        response=httpx.post(speech_url+'/transcribe',
            content=audio,headers={'Content-Type':'application/octet-stream'},timeout=120)
        status = response.status_code
        if status in (413,415,422):
            log_dependency('gigaam', 'transcribe', started, status, 'rejected_audio')
            raise HTTPException(status,response.json().get('detail','Проверьте запись.'))
        response.raise_for_status()
        result=response.json()
        if not isinstance(result.get('text'),str) or not result['text'].strip():
            raise ValueError('Empty GigaAM response')
        log_dependency('gigaam', 'transcribe', started, status)
        return result
    except (httpx.HTTPError, ValueError) as error:
        log_dependency('gigaam', 'transcribe', started, status, type(error).__name__)
        if not use_fallback:
            raise HTTPException(503, 'Сервис распознавания речи недоступен. Попробуйте позже или введите команду текстом.') from None
        result=whisper_transcribe(audio)
        result['warning']='Запасной движок: GigaAM недоступна.'
        result['seconds']=round(perf_counter()-started,2)
        return result

def polish_transcript(result):
    from app.plans.ai import AIPlanner
    raw=result['text']
    started=perf_counter()
    result={**result,'raw_text':raw,'postprocessed':False}
    try:
        text,_=AIPlanner().normalize(raw)
        spoken_numbers = lambda value: Counter(match[1].casefold() for match in re.finditer(
            r'\b(девятнадцат|восемнадцат|семнадцат|шестнадцат|пятнадцат|четырнадцат|тринадцат|двенадцат|одиннадцат|двадцат|тридцат|девяност|восем|девят|десят|сорок|сем|шест|пят|четыр|три|дв|один|одн|полтор|полчас|утр|вечер|ноч)\w*',value,re.I))
        from app.plans.prompts import normalize_transcript
        if spoken_numbers(normalize_transcript(raw)) != spoken_numbers(text):
            text=raw
        result['text']=text
        result['postprocessed']=True
        log_dependency('ai','speech_cleanup',started,200)
    except Exception as error:
        # The recording stays usable when the language model is offline.
        log_dependency('ai','speech_cleanup',started,outcome=type(error).__name__)
        log_result_rejection('speech_cleanup', 'cleanup_failed', error)
        previous=result.get('warning','')
        result['warning']=(previous+' Не удалось улучшить расшифровку. Показан исходный текст.').strip()
    from app.plans.transcript_guard import display_transcript
    result['command_text']=result['text']
    result['text']=display_transcript(result['text'])
    result['cleanup_seconds']=round(perf_counter()-started,2)
    return result

def transcribe_audio(audio: bytes):
    return polish_transcript(_transcribe_audio(audio))
