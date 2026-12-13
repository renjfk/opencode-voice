# List active Windows capture devices as JSON (used by opencode-voice /stt-mic).
# Requires: pip install pycaw
import json
import warnings

warnings.filterwarnings("ignore")
from pycaw.pycaw import AudioUtilities
from pycaw.constants import AudioDeviceState

mic_raw = AudioUtilities.GetMicrophone()
mic = AudioUtilities.CreateDevice(mic_raw) if mic_raw else None
mic_id = mic.id if mic else None

out = []
for dev in AudioUtilities.GetAllDevices(data_flow=1, device_state=15):
    if dev.state != AudioDeviceState.Active:
        continue
    name = dev.FriendlyName
    if not name:
        continue
    out.append({"name": name, "isDefault": dev.id == mic_id})

print(json.dumps(out))