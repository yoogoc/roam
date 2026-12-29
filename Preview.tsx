import { mount } from "nsh";
import { Desktop } from "./src/Workspace";
// The workspace creates and removes isolated sample roots for each preview.
mount(() => <Desktop demo />);
