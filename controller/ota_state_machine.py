"""OTA state machine.

States and the transitions allowed between them.  The controller asks
the machine `can_transition(target)` before changing state and otherwise
treats the enum as opaque labels for log/UI display.
"""

from enum import Enum


class OtaState(str, Enum):
    IDLE         = "IDLE"
    CONNECTING   = "CONNECTING"
    CONNECTED    = "CONNECTED"
    STARTING     = "STARTING"
    TRANSFERRING = "TRANSFERRING"
    COMPLETING   = "COMPLETING"
    DONE         = "DONE"
    ABORTING     = "ABORTING"
    ERROR        = "ERROR"


# Allowed forward transitions.  ABORTING and ERROR can be entered from any
# operational state and are validated separately.
_FORWARD = {
    OtaState.IDLE:         {OtaState.CONNECTING},
    OtaState.CONNECTING:   {OtaState.CONNECTED, OtaState.ERROR, OtaState.IDLE},
    OtaState.CONNECTED:    {OtaState.STARTING, OtaState.IDLE, OtaState.ERROR},
    OtaState.STARTING:     {OtaState.TRANSFERRING, OtaState.ERROR},
    OtaState.TRANSFERRING: {OtaState.COMPLETING, OtaState.ERROR},
    OtaState.COMPLETING:   {OtaState.DONE, OtaState.ERROR},
    OtaState.DONE:         {OtaState.IDLE, OtaState.CONNECTED},
    OtaState.ABORTING:     {OtaState.IDLE, OtaState.ERROR},
    OtaState.ERROR:        {OtaState.IDLE},
}


class OtaStateMachine:
    def __init__(self):
        self._state = OtaState.IDLE

    @property
    def state(self) -> OtaState:
        return self._state

    def can_transition(self, target: OtaState) -> bool:
        if target in (OtaState.ABORTING,):
            # Abort allowed from any active state except IDLE/DONE/ERROR.
            return self._state not in (OtaState.IDLE, OtaState.DONE,
                                       OtaState.ERROR, OtaState.ABORTING)
        if target == OtaState.ERROR:
            return True
        return target in _FORWARD.get(self._state, set())

    def transition(self, target: OtaState) -> bool:
        if not self.can_transition(target):
            return False
        self._state = target
        return True

    def reset(self):
        self._state = OtaState.IDLE
