---
description: Investigate a failing Lua host test and fix the cause (not the test)
argument-hint: "<test name or case>"
---
The Lua host test $ARGUMENTS is failing. Run it alone with `factorio_lua_tests`, read the failing case and the code it exercises, find the cause, fix the mod (not the assertion, unless the test is wrong — then say why), rerun the focused test and the full suite, and report in the Forgeworks layout.
